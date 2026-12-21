"use strict";

const http = require("http");
const crypto = require("crypto");
const { parseSms, normalizePhoneNumber } = require("./SmsParser");

// In-memory rate limiter per IP (max 60 requests per minute)
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60;

setInterval(() => {
  const now = Date.now();
  for (const [ip, item] of rateLimitMap.entries()) {
    if (now - item.start > RATE_LIMIT_WINDOW_MS) {
      rateLimitMap.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function isRateLimited(ip) {
  const now = Date.now();
  let record = rateLimitMap.get(ip);
  if (!record || now - record.start > RATE_LIMIT_WINDOW_MS) {
    rateLimitMap.set(ip, { start: now, count: 1 });
    return false;
  }
  record.count += 1;
  return record.count > RATE_LIMIT_MAX;
}

function safeTimingCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyBinanceWebhookSignature(headers, rawBody, secretKey) {
  if (!secretKey) return { ok: false, reason: "BINANCE_PAY_SECRET_KEY is not configured." };
  const timestamp = String(headers["binancepay-timestamp"] || "").trim();
  const nonce = String(headers["binancepay-nonce"] || "").trim();
  const signature = String(headers["binancepay-signature"] || "").trim().toUpperCase();
  if (!timestamp || !nonce || !signature) {
    return { ok: false, reason: "Missing Binance Pay signature headers." };
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 5 * 60 * 1000) {
    return { ok: false, reason: "Binance Pay webhook timestamp expired." };
  }
  const payload = `${timestamp}\n${nonce}\n${rawBody}\n`;
  const expected = crypto.createHmac("sha512", secretKey).update(payload).digest("hex").toUpperCase();
  if (!safeTimingCompare(signature, expected)) {
    return { ok: false, reason: "Invalid Binance Pay webhook signature." };
  }
  return { ok: true };
}

function parseBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    let tooLarge = false;
    req.on("data", (chunk) => {
      raw += chunk;
      // Protect against gigantic payloads (max 1MB)
      if (raw.length > 1e6) {
        tooLarge = true;
        req.destroy();
        resolve({ __tooLarge: true, __raw: "" });
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      if (!raw) return resolve({ __raw: "" });
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (contentType.includes("application/json")) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return resolve({ ...parsed, __raw: raw });
          }
          return resolve({ raw: parsed, __raw: raw });
        } catch {
          return resolve({ raw, __raw: raw });
        }
      }
      if (contentType.includes("application/x-www-form-urlencoded")) {
        try {
          const params = new URLSearchParams(raw);
          const obj = { __raw: raw };
          for (const [k, v] of params.entries()) obj[k] = v;
          return resolve(obj);
        } catch {
          return resolve({ raw, __raw: raw });
        }
      }
      // Fallback
      resolve({ raw, text: raw, __raw: raw });
    });
    req.on("error", () => {
      if (!tooLarge) resolve({ __raw: "" });
    });
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(data));
}

class SmsWebhookServer {
  constructor({ store, api, port = 3000, secret = "" }) {
    this.store = store;
    this.api = api;
    this.port = Number(process.env.PORT || process.env.SMS_WEBHOOK_PORT || port || 3000);
    this.secret = String(process.env.SMS_WEBHOOK_SECRET || secret || "").trim();
    this.server = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        try {
          await this.handleRequest(req, res);
        } catch (error) {
          console.error("[SMS Webhook] Unhandled request error:", error.message);
          sendJson(res, 500, { ok: false, error: "Internal server error." });
        }
      });

      this.server.on("error", (err) => {
        if (err.code === "EADDRINUSE") {
          console.warn(`[SMS Webhook] Port ${this.port} is in use, server not started.`);
        } else {
          console.error("[SMS Webhook] Server error:", err.message);
        }
        reject(err);
      });

      this.server.listen(this.port, () => {
        console.log(`[SMS Webhook] Server listening on port ${this.port}`);
        if (!this.secret) {
          console.warn("[SECURITY WARN] SMS_WEBHOOK_SECRET is empty. Set SMS_WEBHOOK_SECRET in .env for protected production hosting.");
        }
        resolve(this.server);
      });
    });
  }

  stop() {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }

  async handleRequest(req, res) {
    const clientIp = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress || "unknown";
    if (isRateLimited(clientIp)) {
      sendJson(res, 429, { ok: false, error: "Too many requests. Please slow down." });
      return;
    }

    const url = new URL(req.url, `http://localhost:${this.port}`);
    const method = req.method.toUpperCase();

    // CORS preflight
    if (method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, authorization, x-webhook-secret",
      });
      res.end();
      return;
    }

    // Health check
    if (method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
      sendJson(res, 200, {
        ok: true,
        service: "sms-webhook",
        status: "active",
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Diagnostics endpoint (strictly fail-closed: ALWAYS requires secret)
    if (method === "GET" && url.pathname === "/api/sms/diagnostics") {
      const qToken = url.searchParams.get("secret") || req.headers["x-webhook-secret"] || "";
      if (!this.secret || !safeTimingCompare(qToken, this.secret)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      const recentTransfers = this.store.db.prepare("SELECT id, provider, amount_piasters, sender_phone, sender_name, status, trx_id, raw_message, received_at FROM sms_transfers ORDER BY id DESC LIMIT 10").all();
      const recentTopups = this.store.db.prepare("SELECT id, user_id, amount_piasters, status, sender_identifier, validate_attempts, last_error, created_at, updated_at FROM topups ORDER BY id DESC LIMIT 10").all();
      sendJson(res, 200, { ok: true, transfers: recentTransfers, topups: recentTopups });
      return;
    }

    // Webhook endpoint
    if (url.pathname === "/api/sms/webhook") {
      // Support GET requests from API Gateway apps (e.g. the mobile app sending ?id=...&status=...&message=...)
      if (method === "GET") {
        const qMessage = url.searchParams.get("message") || url.searchParams.get("text") ||
          url.searchParams.get("body") || url.searchParams.get("sms") || url.searchParams.get("content") || "";

        // If no message in query params, treat as a simple status check
        if (!qMessage) {
          sendJson(res, 200, { ok: true, message: "SMS Webhook endpoint is active. Use POST or GET with ?message= to submit SMS messages." });
          return;
        }

        // Authenticate secret token from query string for GET requests
        const qToken = url.searchParams.get("secret") || url.searchParams.get("token") ||
          req.headers["x-webhook-secret"] || req.headers["authorization"]?.replace(/^Bearer\s+/i, "").trim() || "";
        if (this.secret) {
          if (!qToken || !safeTimingCompare(qToken, this.secret)) {
            sendJson(res, 401, { ok: false, error: "Unauthorized. Invalid or missing secret token." });
            return;
          }
        }

        // Process the SMS message from GET params
        return await this._processSmsText(qMessage, res);
      }

      if (method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed. Use POST or GET." });
        return;
      }

      const body = await parseBody(req);
      if (body.__tooLarge) {
        sendJson(res, 413, { ok: false, error: "Payload too large." });
        return;
      }

      // Handle ping/test events from webhook dashboards (e.g. mysmsgate.net)
      const eventType = String(body.event || body.eventType || body.type || "").toLowerCase();
      if (eventType.includes("ping") || eventType.includes("test") || body.action === "ping") {
        sendJson(res, 200, { ok: true, status: "pong", message: "Webhook verified successfully." });
        return;
      }

      // Authenticate secret token using timing-safe comparison
      const authHeader = req.headers["x-webhook-secret"] || req.headers["authorization"] || "";
      const cleanHeader = authHeader.replace(/^Bearer\s+/i, "").trim();
      const token = cleanHeader || url.searchParams.get("secret") || body.secret || "";

      // Authenticate secret token using timing-safe comparison (fail-closed in production)
      if (!this.secret && process.env.NODE_ENV === "production") {
        sendJson(res, 401, { ok: false, error: "Webhook secret is not configured." });
        return;
      }
      if (this.secret) {
        if (!token || !safeTimingCompare(token, this.secret)) {
          sendJson(res, 401, { ok: false, error: "Unauthorized. Invalid or missing secret token." });
          return;
        }
      }

      // Extract message text from common forwarder body keys (including mysmsgate.net / sms-gate.app / android-sms-gateway)
      const payloadObj = (body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)) ? body.payload : {};
      const senderInfo = payloadObj.sender || body.sender || "unknown";

      // Handle batched SMS from sms-gate.app
      if (Array.isArray(body.payload) && body.payload.length > 0) {
        console.log(`[SMS Webhook] Processing batched SMS event (${body.payload.length} messages) from device ${body.deviceId || "unknown"}`);
        let lastResult = null;
        for (const item of body.payload) {
          const itemText = item.message || item.text || item.body || "";
          const itemPhone = item.phoneNumber || item.from || "";
          const itemSender = item.sender || body.sender || "unknown";
          if (itemText) {
            lastResult = await this._processSmsText(itemText, null, itemPhone, itemSender);
          }
        }
        sendJson(res, 200, { ok: true, status: "batch_processed", count: body.payload.length, last: lastResult });
        return;
      }

      const rawText = body.message || payloadObj.message || body.text || payloadObj.text || body.body || body.content || body.sms || body.raw || "";
      if (!rawText) {
        sendJson(res, 400, { ok: false, error: "Missing message/text in request body." });
        return;
      }

      // Extract sender phone number if provided by sms-gate.app in payload.phoneNumber
      // This is the number that SENT the SMS (e.g. Vodafone cash sender number)
      const senderPhone = payloadObj.phoneNumber || body.phoneNumber || payloadObj.from || body.from || "";

      console.log(`[SMS Webhook] Received SMS [Sender: ${senderInfo}${senderPhone ? ` | Phone: ${senderPhone}` : ""}]: "${rawText.replace(/\r?\n/g, ' ').slice(0, 80)}"`);
      return await this._processSmsText(rawText, res, senderPhone, senderInfo);
    }

    // Binance Pay Webhook (strictly signature-verified)
    if (url.pathname === "/api/binance/webhook") {
      if (method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed. Use POST." });
        return;
      }

      const body = await parseBody(req);
      if (body.__tooLarge) {
        sendJson(res, 413, { ok: false, error: "Payload too large." });
        return;
      }

      const binanceSecret = String(process.env.BINANCE_PAY_SECRET_KEY || "").trim();
      const sigCheck = verifyBinanceWebhookSignature(req.headers, body.__raw || "", binanceSecret);
      if (!sigCheck.ok) {
        console.warn(`[SECURITY ALERT] Rejected unverified Binance webhook: ${sigCheck.reason}`);
        sendJson(res, 401, { returnCode: "FAIL", returnMessage: "Unauthorized webhook signature." });
        return;
      }

      const bizStatus = body.bizStatus || body.data?.status || body.status || "";
      let rawData = body;
      if (body.data) {
        if (typeof body.data === "string") {
          try {
            rawData = JSON.parse(body.data);
          } catch {
            sendJson(res, 400, { returnCode: "FAIL", returnMessage: "Invalid JSON in data field." });
            return;
          }
        } else if (typeof body.data === "object") {
          rawData = body.data;
        }
      }
      const merchantTradeNo = rawData.merchantTradeNo || body.merchantTradeNo || "";

      if (!merchantTradeNo) {
        sendJson(res, 400, { ok: false, error: "Missing merchantTradeNo in payload." });
        return;
      }

      if (bizStatus === "PAY_SUCCESS" || rawData.status === "PAID" || rawData.orderStatus === "PAID") {
        const topup = this.store.db.prepare("SELECT * FROM topups WHERE provider_order_id = ?").get(merchantTradeNo);
        if (topup && topup.status === "pending") {
          try {
            const claimResult = this.store.verifyAndClaimBinanceTopup(topup.user_id, topup.id, {
              ...rawData,
              isPaid: true,
              merchantTradeNo,
            });

            if (claimResult.ok && this.api && topup.user_id) {
              const amountEgp = (topup.amount_piasters / 100).toFixed(2);
              const balanceEgp = (claimResult.balance / 100).toFixed(2);
              const notification = [
                "🎉 تم استلام شحن Binance Pay بنجاح!",
                "━━━━━━━━━━━━━━━━━━━━━━━━",
                `💵 المبلغ المضاف: ${amountEgp} جنيه`,
                `🪙 وسيلة الدفع: Binance Pay (USDT)`,
                `🧾 رقم الطلب: ${merchantTradeNo}`,
                `💰 رصيدك الحالي: ${balanceEgp} جنيه`,
              ].join("\n");

              this.api.sendMessage(topup.user_id, notification).catch(() => { });
            }
          } catch (err) {
            console.error("[Binance Webhook] Auto-credit error:", err.message);
          }
        }
      }

      sendJson(res, 200, { returnCode: "SUCCESS", returnMessage: null });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found." });
  }

  // Helper to verify if an SMS is from official e& money
  _isEAndMoney(senderInfo = "", rawText = "") {
    const normSender = String(senderInfo || "").toLowerCase().replace(/[\s_-]+/g, "");
    const normText = String(rawText || "").toLowerCase();

    const eAndPatterns = [
      "e&money",
      "e&",
      "etisalat",
      "etisalatcash",
      "eandmoney",
      "اتصالات",
      "اتصالاتكاش"
    ];

    const senderMatches = senderInfo && senderInfo !== "unknown" && eAndPatterns.some((p) => normSender.includes(p));
    const textMatches = (
      normText.includes("e& money") ||
      normText.includes("e&money") ||
      normText.includes("اتصالات كاش") ||
      normText.includes("اتصالات") ||
      normText.includes("e&") ||
      normText.includes("المسجل باسم") ||
      /المسجل\s*باسم/i.test(rawText)
    );

    if (senderMatches) return true;
    if (textMatches) return true;
    return false;
  }

  // Shared SMS processing logic used by both GET and POST handlers
  async _processSmsText(rawText, res, senderPhone = "", senderInfo = "") {
    const sendOrReturn = (statusCode, data) => {
      if (res) sendJson(res, statusCode, data);
      return data;
    };

    // 1. Anti-Spoofing Protection:
    // If the forwarder app provided the SMS sender ID (the phone number/sender that transmitted the SMS to the phone),
    // check if it's a personal Egyptian mobile number.
    // Official wallet notifications ALWAYS come from alphanumeric IDs (e.g. e& money, EtisalatCash),
    // NEVER from a random personal 11-digit mobile SIM card.
    if (senderInfo) {
      const normSenderInfo = normalizePhoneNumber(senderInfo);
      if (normSenderInfo && normSenderInfo.startsWith("01") && normSenderInfo.length === 11) {
        console.warn(`[SECURITY ALERT] Rejected potential SMS spoofing! SMS claiming to be wallet payment originated from personal mobile SIM: ${senderInfo}`);
        return sendOrReturn(403, {
          ok: false,
          error: "Rejected: SMS originated from a personal mobile SIM card, not an official wallet or bank sender ID.",
        });
      }
    }

    // 2. Strict Filter: e& money only (to prevent fraud and confusion)
    const onlyEAndMoney = process.env.AUTO_TOPUP_ONLY_EAND_MONEY !== "false";
    if (onlyEAndMoney && !this._isEAndMoney(senderInfo, rawText)) {
      console.warn(`[SMS Webhook] Ignored non-e& money message [Sender: ${senderInfo}]: "${String(rawText).slice(0, 80)}"`);
      return sendOrReturn(200, {
        ok: false,
        status: "ignored_not_eand_money",
        reason: "Message ignored: only official e& money notifications are processed to prevent fraud and confusion.",
      });
    }

    // 3. Parse SMS text
    const parsed = parseSms(rawText, { senderInfo, senderPhone });
    if (!parsed || !parsed.ok) {
      return sendOrReturn(200, {
        ok: false,
        status: "ignored",
        reason: "Message is not a recognized wallet transfer SMS.",
        rawPreview: String(rawText).slice(0, 100),
      });
    }

    // Override senderPhone if not found in SMS text but provided externally (and not equal to receiver SIM)
    const receiverNum = normalizePhoneNumber(process.env.AUTO_TOPUP_WALLET_RECEIVER || "01104826670");
    if (!parsed.senderPhone && senderPhone) {
      const normExternal = normalizePhoneNumber(senderPhone);
      if (normExternal && normExternal.length >= 10 && normExternal !== receiverNum) {
        parsed.senderPhone = normExternal;
      }
    }

    // Record in database
    const recordResult = this.store.recordSmsTransfer(parsed);
    if (recordResult.duplicate) {
      return sendOrReturn(200, {
        ok: true,
        status: "duplicate_ignored",
        trxId: parsed.trxId,
        message: "Transfer already recorded previously.",
      });
    }

    // Look for pending top-up waiting for this transfer
    let autoCredited = false;
    const pendingTopup = this.store.findPendingTopupForSms(
      parsed.senderPhone,
      parsed.amountPiasters,
      new Date().toISOString(),
      parsed.senderName
    );

    if (pendingTopup) {
      try {
        // Use the transfer already returned from recordSmsTransfer (no extra DB query needed)
        const smsTransfer = recordResult.transfer;
        if (!smsTransfer) {
          throw new Error("SMS transfer record missing after insert.");
        }

        const claimResult = this.store.autoClaimSmsTopup(pendingTopup, smsTransfer);

        if (claimResult.ok) {
          autoCredited = true;
          // Check if this was a direct product order payment
          let directOrder = null;
          try {
            if (pendingTopup.raw_response_json && pendingTopup.raw_response_json.startsWith("{")) {
              const meta = JSON.parse(pendingTopup.raw_response_json);
              directOrder = meta.directOrder || null;
            }
          } catch { }

          if (directOrder && directOrder.productId && this.api && pendingTopup.user_id) {
            try {
              const purchaseRes = this.store.purchase(pendingTopup.user_id, directOrder.productId, { quantity: directOrder.quantity || 1 });
              if (purchaseRes.ok) {
                const totalEgp = (purchaseRes.order.total_piasters / 100).toFixed(2);
                const remBalanceEgp = (purchaseRes.balance / 100).toFixed(2);
                let orderMsg = "";
                if (purchaseRes.order.fulfillment_type === "ready_stock") {
                  orderMsg = [
                    "🎉 تم تأكيد تحويلك وتسليم طلبك بنجاح!",
                    "━━━━━━━━━━━━━━━━━━━━━━━━",
                    `📦 المنتج: ${purchaseRes.product.title}`,
                    `🔢 الكمية: ${purchaseRes.order.quantity} قطعة`,
                    `💰 الإجمالي: ${totalEgp} جنيه`,
                    `💰 رصيدك المتبقي: ${remBalanceEgp} جنيه`,
                    "",
                    "🔑 بيانات ومحتوى المنتج المسلم لك:",
                    purchaseRes.deliveryText
                  ].join("\n");
                } else {
                  orderMsg = [
                    "🎉 تم تأكيد تحويلك واستلام طلبك بنجاح!",
                    "━━━━━━━━━━━━━━━━━━━━━━━━",
                    `📦 المنتج: ${purchaseRes.product.title}`,
                    `🔢 الكمية: ${purchaseRes.order.quantity} قطعة`,
                    `💰 الإجمالي: ${totalEgp} جنيه`,
                    "سيقوم الفريق بتجهيز وتسليم طلبك في أقرب وقت."
                  ].join("\n");
                }
                this.api.sendMessage(pendingTopup.user_id, orderMsg).catch(() => { });
                return sendOrReturn(200, {
                  ok: true,
                  status: "direct_order_fulfilled",
                  trxId: parsed.trxId,
                  orderId: purchaseRes.order.id,
                  autoCredited: true,
                });
              }
            } catch (pErr) {
              console.error("[SMS Webhook] Direct order auto-purchase error:", pErr.message);
            }
          }

          // Normal topup notification on Telegram
          if (this.api && pendingTopup.user_id) {
            const amountEgp = (parsed.amountPiasters / 100).toFixed(2);
            const balanceEgp = (claimResult.balance / 100).toFixed(2);
            const senderDetail = parsed.senderName
              ? `👤 اسم المحوِّل: ${parsed.rawSenderName || parsed.senderName}`
              : `📱 رقم المحول: ${parsed.senderPhone}`;
            const providerName = parsed.provider === "etisalat_cash" ? "e& money (اتصالات كاش)" : "المحفظة الإلكترونية";

            const notification = [
              "🎉 تم تأكيد استلام تحويلك بنجاح!",
              "━━━━━━━━━━━━━━━━━━━━━━━━",
              `💵 المبلغ المضاف: ${amountEgp} جنيه`,
              `📱 وسيلة الدفع: ${providerName}`,
              senderDetail,
              `🧾 كود العملية: ${parsed.trxId.replace(/^\w+_/, "")}`,
              `💰 رصيدك الحالي: ${balanceEgp} جنيه`,
            ].join("\n");

            this.api.sendMessage(pendingTopup.user_id, notification).catch(() => { });
          }
        }
      } catch (err) {
        console.error("[SMS Webhook] Auto-credit error:", err.message);
      }
    }

    return sendOrReturn(200, {
      ok: true,
      status: "recorded",
      trxId: parsed.trxId,
      amountEgp: parsed.amountEgp,
      senderPhone: parsed.senderPhone,
      senderName: parsed.senderName || "",
      autoCredited,
    });
  }
}

module.exports = {
  SmsWebhookServer,
};
