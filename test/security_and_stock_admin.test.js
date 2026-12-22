"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { openStoreDatabase } = require("../src/StoreDatabase");
const { StoreService } = require("../src/StoreService");
const { SecretBox } = require("../src/SecretBox");
const { SmsWebhookServer } = require("../src/SmsWebhookServer");
const { isNameMatch } = require("../src/SmsParser");

function fixture() {
  const dbPath = path.join(__dirname, `test_sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.db`);
  const secretBox = new SecretBox("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  const db = openStoreDatabase(dbPath);
  const store = new StoreService({ db, secretBox });
  const cleanup = () => {
    try { db.close(); } catch {}
    try { fs.unlinkSync(dbPath); } catch {}
  };
  return { store, cleanup };
}

function httpRequest(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr = options.body !== undefined ? String(options.body) : "";
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: reqPath,
      method: options.method || "GET",
      headers: {
        ...(bodyStr ? { "content-type": "application/json", "content-length": Buffer.byteLength(bodyStr) } : {}),
        ...(options.headers || {}),
      },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, raw: data, json });
      });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

test("Admin stock: list, delete single item, protect sold item, and restrict non-admin", () => {
  const { store, cleanup } = fixture();
  try {
    store.ensureSuperAdmin("100", { displayName: "Admin" });
    store.ensureUser({ id: "200", first_name: "Buyer" });

    const product = store.createProduct("100", {
      title: "ChatGPT Plus",
      pricePiasters: 5000,
      fulfillmentType: "ready_stock",
    });

    store.addStock("100", product.id, ["KEY-111", "KEY-222", "KEY-333"]);

    // Non-admin cannot view or delete stock
    assert.throws(() => store.listAvailableStock("200", product.id));
    const initialList = store.listAvailableStock("100", product.id, { limit: 10, offset: 0 });
    assert.equal(initialList.total, 3);
    assert.deepEqual(initialList.items.map((i) => i.payload), ["KEY-111", "KEY-222", "KEY-333"]);

    assert.throws(() => store.deleteStockItem("200", product.id, initialList.items[0].id));

    // Delete a single available item (KEY-222)
    const delRes = store.deleteStockItem("100", product.id, initialList.items[1].id);
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.product.available_stock, 2);

    // Remaining should be KEY-111 and KEY-333
    const afterDel = store.listAvailableStock("100", product.id, { limit: 10, offset: 0 });
    assert.deepEqual(afterDel.items.map((i) => i.payload), ["KEY-111", "KEY-333"]);

    // Sell KEY-111 to Buyer
    store.adminCreditUser("100", "200", 5000);
    const purchase = store.purchase("200", product.id, { quantity: 1 });
    assert.equal(purchase.ok, true);
    assert.equal(purchase.deliveryText, "KEY-111");

    // Trying to delete sold item must NOT delete it
    const delSold = store.deleteStockItem("100", product.id, afterDel.items[0].id);
    assert.equal(delSold.deleted, false);

    // Clear all remaining available stock (KEY-333)
    const cleared = store.clearAvailableStock("100", product.id);
    assert.equal(cleared, 1);
    assert.equal(store.getProduct(product.id).available_stock, 0);
  } finally {
    cleanup();
  }
});

test("Security: isNameMatch blocks 2-letter substrings and single common word when requireTwoWordsIfMulti", () => {
  // Arbitrary substring attacks MUST fail
  assert.equal(isNameMatch("مح", "محمد احمد علي"), false);
  assert.equal(isNameMatch("مد", "محمد احمد علي"), false);
  assert.equal(isNameMatch("احم", "محمد احمد علي"), false);
  assert.equal(isNameMatch("mo", "MOHAMED AHMED ALI"), false);

  // Single common first name against full multi-word name MUST fail in strict mode
  assert.equal(isNameMatch("محمد", "محمد احمد علي", { requireTwoWordsIfMulti: true }), false);
  assert.equal(isNameMatch("mohamed", "MOHAMED AHMED ALI", { requireTwoWordsIfMulti: true }), false);

  // Two real words matching MUST succeed in strict mode
  assert.equal(isNameMatch("محمد احمد", "محمد احمد علي", { requireTwoWordsIfMulti: true }), true);
  assert.equal(isNameMatch("مصطفى كامل", "MOSTAFA KAMEL", { requireTwoWordsIfMulti: true }), true);
});

test("Security: Wallet topup rejects partial phone, partial trx_id, and brute-force topup spam", () => {
  const { store, cleanup } = fixture();
  try {
    store.ensureUser({ id: "300", first_name: "Attacker" });
    store.recordSmsTransfer({
      trxId: "eand_9876543210",
      senderPhone: "01012345678",
      amountPiasters: 10000,
      provider: "etisalat_cash",
      paymentMethod: "wallet",
      rawMessage: "تم استلام مبلغ 100 ج.م من 01012345678 رقم العملية 9876543210",
    });

    const topup = store.createAutoTopup("300", 10000, "wallet", "01104826670");

    // Partial or full trx_id must be rejected (phone only)
    assert.throws(() => store.verifyAndClaimSmsTopup("300", topup.id, "987654"));
    assert.throws(() => store.verifyAndClaimSmsTopup("300", topup.id, "9876543210"));

    // Partial phone must NOT match
    assert.throws(() => store.verifyAndClaimSmsTopup("300", topup.id, "0101"));

    // Real full phone MUST match
    const valid = store.verifyAndClaimSmsTopup("300", topup.id, "01012345678");
    assert.equal(valid.ok, true);
    assert.equal(store.balance("300"), 10000);

    // Anti-spam: cannot create > 10 pending topups in the active window
    store.ensureUser({ id: "301", first_name: "Spammer" });
    for (let i = 0; i < 10; i += 1) {
      store.createAutoTopup("301", 5000, "wallet", "01104826670");
    }
    assert.throws(() => store.createAutoTopup("301", 5000, "wallet", "01104826670"));
  } finally {
    cleanup();
  }
});

test("Security: Binance Pay rejects underpaid amounts and unsigned webhooks", async () => {
  const { store, cleanup } = fixture();
  const prevBinanceSecret = process.env.BINANCE_PAY_SECRET_KEY;
  const prevRate = process.env.BINANCE_USDT_RATE;
  process.env.BINANCE_PAY_SECRET_KEY = "test_binance_secret_key_123";
  process.env.BINANCE_USDT_RATE = "50";

  const server = new SmsWebhookServer({ store, api: null, port: 0, secret: "sms_secret_xyz" });
  try {
    store.ensureUser({ id: "400", first_name: "User" });
    const topup = store.createAutoTopup("400", 10000, "binance", "1221301796"); // 100 EGP = 2 USDT

    // Underpaid attempt (0.50 USDT instead of 2.00 USDT) MUST fail
    const underpaid = store.verifyAndClaimBinanceTopup("400", topup.id, {
      isPaid: true,
      orderAmount: "0.50",
      merchantTradeNo: topup.provider_order_id,
    });
    assert.equal(underpaid.ok, false);
    assert.equal(store.balance("400"), 0);

    await server.start();
    const port = server.server.address().port;

    // 1. Diagnostics endpoint rejects missing/wrong secret
    const diagBad = await httpRequest(port, "/api/sms/diagnostics");
    assert.equal(diagBad.status, 401);

    // 2. Unsigned forged Binance webhook MUST be rejected with 401
    const payloadObj = {
      bizStatus: "PAY_SUCCESS",
      data: JSON.stringify({
        merchantTradeNo: topup.provider_order_id,
        orderAmount: "2.00",
        status: "PAID",
      }),
    };
    const rawBody = JSON.stringify(payloadObj);

    const forged = await httpRequest(port, "/api/binance/webhook", {
      method: "POST",
      body: rawBody,
    });
    assert.equal(forged.status, 401);
    assert.equal(store.balance("400"), 0);

    // 3. Properly HMAC-SHA512 signed Binance webhook MUST succeed and credit exactly once
    const timestamp = String(Date.now());
    const nonce = "nonce123456";
    const sigPayload = `${timestamp}\n${nonce}\n${rawBody}\n`;
    const signature = crypto
      .createHmac("sha512", process.env.BINANCE_PAY_SECRET_KEY)
      .update(sigPayload)
      .digest("hex")
      .toUpperCase();

    const validWebhook = await httpRequest(port, "/api/binance/webhook", {
      method: "POST",
      body: rawBody,
      headers: {
        "binancepay-timestamp": timestamp,
        "binancepay-nonce": nonce,
        "binancepay-signature": signature,
      },
    });
    assert.equal(validWebhook.status, 200);
    assert.equal(store.balance("400"), 10000);
  } finally {
    server.stop();
    if (prevBinanceSecret === undefined) delete process.env.BINANCE_PAY_SECRET_KEY;
    else process.env.BINANCE_PAY_SECRET_KEY = prevBinanceSecret;
    if (prevRate === undefined) delete process.env.BINANCE_USDT_RATE;
    else process.env.BINANCE_USDT_RATE = prevRate;
    cleanup();
  }
});
