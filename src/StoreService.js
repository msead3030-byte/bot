"use strict";

const crypto = require("crypto");
const { normalizePhoneNumber, normalizeSenderName, isNameMatch } = require("./SmsParser");

const FULFILLMENT_TYPES = new Set(["ready_stock", "assisted"]);
const MANUAL_PAYMENT_METHODS = new Set(["wallet", "binance"]);
const MIN_TOPUP_PIASTERS = 10 * 100;
const MAX_TOPUP_PIASTERS = 5000 * 100;

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 2000) {
  return String(value || "").trim().replace(/\s+\n/g, "\n").slice(0, maxLength);
}

function parseJson(value, fallback = {}) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function json(value) {
  return JSON.stringify(value || {});
}

function safeTelegramId(value, label = "Telegram ID") {
  const id = String(value || "").trim();
  if (!/^\d+$/.test(id)) throw new Error(`${label} is invalid.`);
  return id;
}

function orderRef(prefix = "ORD") {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function assertPositivePiasters(value, label = "Amount") {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount <= 0) throw new Error(`${label} must be a positive whole number.`);
  return amount;
}

function assertTopupAmount(amountPiasters, allowAnyPositive = false) {
  const amount = assertPositivePiasters(amountPiasters, "Top-up amount");
  if (!allowAnyPositive) {
    if (amount < MIN_TOPUP_PIASTERS || amount > MAX_TOPUP_PIASTERS) {
      throw new Error("مبلغ الشحن يجب أن يكون بين 10 و 5,000 جنيه.");
    }
  }
  if (amount % 100 !== 0) throw new Error("يرجى إدخال مبلغ صحيح بالجنيه بدون كسور، مثال: 50 أو 100.");
  return amount;
}

class StoreService {
  constructor(options = {}) {
    this.db = options.db;
    this.secretBox = options.secretBox;
    this.cashupClient = options.cashupClient || null;
    if (!this.db) throw new Error("StoreService requires a database.");
    if (!this.secretBox) throw new Error("StoreService requires SecretBox.");
  }

  ensureUser(from = {}) {
    const id = safeTelegramId(from.id || from.telegram_id || from.telegramId, "User ID");
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO users (telegram_id, username, first_name, last_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(telegram_id) DO UPDATE SET
        username = excluded.username,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        updated_at = excluded.updated_at
    `).run(
      id,
      cleanText(from.username, 80),
      cleanText(from.first_name || from.firstName, 120),
      cleanText(from.last_name || from.lastName, 120),
      at,
      at
    );
    return id;
  }

  getUser(userId) {
    return this.db.prepare("SELECT * FROM users WHERE telegram_id = ?").get(String(userId)) || null;
  }

  getAllUserIds() {
    const rows = this.db.prepare("SELECT telegram_id FROM users").all();
    return rows.map((r) => String(r.telegram_id));
  }

  getUserLanguage(userId) {
    return this.getUser(userId)?.language || "ar";
  }

  setUserLanguage(userId, lang) {
    const id = safeTelegramId(userId, "User ID");
    const value = ["ar", "en"].includes(String(lang)) ? String(lang) : "ar";
    this.db.prepare("UPDATE users SET language = ?, updated_at = ? WHERE telegram_id = ?").run(value, nowIso(), id);
    return value;
  }

  ensureMerchant(telegramId, options = {}) {
    const id = safeTelegramId(telegramId, "Merchant ID");
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO merchants (telegram_id, display_name, status, added_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(telegram_id) DO UPDATE SET
        display_name = COALESCE(NULLIF(excluded.display_name, ''), merchants.display_name),
        status = excluded.status,
        updated_at = excluded.updated_at
    `).run(
      id,
      cleanText(options.displayName || "", 160),
      options.status || "active",
      options.addedBy ? safeTelegramId(options.addedBy, "Admin ID") : "",
      at,
      at
    );
    return this.getMerchant(id);
  }

  getMerchant(telegramId) {
    return this.db.prepare("SELECT * FROM merchants WHERE telegram_id = ?").get(String(telegramId)) || null;
  }

  isActiveMerchant(telegramId) {
    return this.getMerchant(telegramId)?.status === "active";
  }

  listMerchants() {
    return this.db.prepare(`
      SELECT m.*,
        (SELECT COUNT(*) FROM products p WHERE p.merchant_id = m.telegram_id) AS product_count,
        (SELECT COUNT(*) FROM orders o WHERE o.merchant_id = m.telegram_id) AS order_count,
        (SELECT COALESCE(SUM(o.total_piasters), 0) FROM orders o WHERE o.merchant_id = m.telegram_id) AS gross_piasters
      FROM merchants m
      ORDER BY m.status ASC, gross_piasters DESC, m.created_at ASC
    `).all();
  }

  ensureSuperAdmin(telegramId, options = {}) {
    const id = safeTelegramId(telegramId, "Admin ID");
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO super_admins (telegram_id, display_name, status, added_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(telegram_id) DO UPDATE SET
        display_name = COALESCE(NULLIF(excluded.display_name, ''), super_admins.display_name),
        status = excluded.status,
        updated_at = excluded.updated_at
    `).run(
      id,
      cleanText(options.displayName || "", 160),
      options.status || "active",
      options.addedBy ? safeTelegramId(options.addedBy, "Admin ID") : "",
      at,
      at
    );
    this.ensureMerchant(id, {
      displayName: options.displayName || `Admin ${id}`,
      addedBy: options.addedBy || id,
      status: "active",
    });
    return this.getSuperAdmin(id);
  }

  getSuperAdmin(telegramId) {
    return this.db.prepare("SELECT * FROM super_admins WHERE telegram_id = ?").get(String(telegramId)) || null;
  }

  isSuperAdmin(telegramId) {
    return this.getSuperAdmin(telegramId)?.status === "active";
  }

  assertSuperAdmin(telegramId) {
    const id = safeTelegramId(telegramId, "Admin ID");
    if (!this.isSuperAdmin(id)) throw new Error("Admin permission is required.");
    return id;
  }

  assertActiveStaff(telegramId, label = "Staff ID") {
    const id = safeTelegramId(telegramId, label);
    if (!this.isSuperAdmin(id) && !this.isActiveMerchant(id)) throw new Error("Staff account is not active.");
    return id;
  }

  assertProductManager(telegramId, productId) {
    const id = this.assertActiveStaff(telegramId, "Merchant ID");
    const product = this.getProduct(productId);
    if (!product || (product.merchant_id !== id && !this.isSuperAdmin(id))) throw new Error("Product not found.");
    return { id, product };
  }

  listSuperAdmins() {
    return this.db.prepare("SELECT * FROM super_admins ORDER BY status ASC, created_at ASC").all();
  }

  addMerchant(adminId, telegramId, options = {}) {
    const admin = this.assertSuperAdmin(adminId);
    const id = safeTelegramId(telegramId, "Merchant ID");
    if (!this.getUser(id)) this.ensureUser({ id });
    return this.ensureMerchant(id, {
      displayName: options.displayName || "",
      addedBy: admin,
      status: "active",
    });
  }

  addSuperAdmin(adminId, telegramId, options = {}) {
    const admin = this.assertSuperAdmin(adminId);
    const id = safeTelegramId(telegramId, "Admin ID");
    if (!this.getUser(id)) this.ensureUser({ id });
    return this.ensureSuperAdmin(id, {
      displayName: options.displayName || "",
      addedBy: admin,
      status: "active",
    });
  }

  deactivateMerchant(adminId, telegramId) {
    const admin = this.assertSuperAdmin(adminId);
    const id = safeTelegramId(telegramId, "Merchant ID");
    if (this.isSuperAdmin(id)) throw new Error("Remove the admin role before removing this merchant.");
    const merchant = this.getMerchant(id);
    if (!merchant || merchant.status !== "active") throw new Error("Active merchant was not found.");
    const at = nowIso();
    this.db.transaction(() => {
      this.db.prepare("UPDATE merchants SET status = 'inactive', updated_at = ? WHERE telegram_id = ?").run(at, id);
      this.db.prepare("UPDATE products SET status = 'paused', updated_at = ? WHERE merchant_id = ? AND status = 'active'").run(at, id);
    })();
    return { removedBy: admin, merchant: this.getMerchant(id) };
  }

  deactivateSuperAdmin(adminId, telegramId) {
    const admin = this.assertSuperAdmin(adminId);
    const id = safeTelegramId(telegramId, "Admin ID");
    if (id === admin) throw new Error("An admin cannot remove their own role.");
    const target = this.getSuperAdmin(id);
    if (!target || target.status !== "active") throw new Error("Active admin was not found.");
    const activeCount = Number(this.db.prepare("SELECT COUNT(*) AS count FROM super_admins WHERE status = 'active'").get().count || 0);
    if (activeCount <= 1) throw new Error("The last active admin cannot be removed.");
    const at = nowIso();
    this.db.transaction(() => {
      this.db.prepare("UPDATE super_admins SET status = 'inactive', updated_at = ? WHERE telegram_id = ?").run(at, id);
      this.db.prepare("UPDATE merchants SET status = 'inactive', updated_at = ? WHERE telegram_id = ?").run(at, id);
      this.db.prepare("UPDATE products SET status = 'paused', updated_at = ? WHERE merchant_id = ? AND status = 'active'").run(at, id);
    })();
    return { removedBy: admin, admin: this.getSuperAdmin(id) };
  }

  resolveUserId(input) {
    const raw = String(input || "").trim().replace(/^@/, "");
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      const row = this.db.prepare("SELECT telegram_id FROM users WHERE telegram_id = ?").get(raw);
      return row ? row.telegram_id : raw;
    }
    const row = this.db.prepare("SELECT telegram_id FROM users WHERE username = ? COLLATE NOCASE").get(raw);
    return row ? row.telegram_id : null;
  }

  countUsers() {
    return Number(this.db.prepare("SELECT COUNT(*) AS count FROM users").get()?.count || 0);
  }

  listUsers(limit = 20, offset = 0) {
    return this.db.prepare(`
      SELECT telegram_id, username, first_name, last_name, language, created_at
      FROM users
      ORDER BY created_at ASC
      LIMIT ? OFFSET ?
    `).all(Math.max(1, Math.min(50, Number(limit || 20))), Math.max(0, Number(offset || 0)));
  }

  listCustomers(options = {}) {
    const limit = Math.max(1, Math.min(50, Number(options.limit || 10)));
    const offset = Math.max(0, Number(options.offset || 0));
    const search = cleanText(options.search || "", 100).replace(/^@/, "").toLowerCase();

    let whereClause = "";
    let params = [];
    if (search) {
      whereClause = "WHERE (LOWER(u.telegram_id) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(u.first_name) LIKE ? OR LOWER(u.last_name) LIKE ?)";
      const pattern = `%${search}%`;
      params = [pattern, pattern, pattern, pattern];
    }

    const countRow = this.db.prepare(`SELECT COUNT(*) AS total FROM users u ${whereClause}`).get(...params);
    const total = Number(countRow?.total || 0);

    const rows = this.db.prepare(`
      SELECT 
        u.telegram_id,
        u.username,
        u.first_name,
        u.last_name,
        u.language,
        u.created_at,
        COALESCE((
          SELECT SUM(amount_piasters) FROM ledger 
          WHERE user_id = u.telegram_id AND amount_piasters > 0
        ), 0) AS total_recharged,
        COALESCE((
          SELECT SUM(amount_piasters) FROM ledger 
          WHERE user_id = u.telegram_id
        ), 0) AS current_balance,
        (SELECT COUNT(*) FROM orders WHERE user_id = u.telegram_id) AS order_count,
        (SELECT COALESCE(SUM(total_piasters), 0) FROM orders WHERE user_id = u.telegram_id AND status != 'cancelled') AS total_spent
      FROM users u
      ${whereClause}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    return { total, customers: rows };
  }

  getCustomerDetails(userId) {
    const targetId = safeTelegramId(userId, "User ID");
    const user = this.getUser(targetId);
    if (!user) return null;

    const balance = this.balance(targetId);
    const totalRechargedRow = this.db.prepare("SELECT COALESCE(SUM(amount_piasters), 0) AS total FROM ledger WHERE user_id = ? AND amount_piasters > 0").get(targetId);
    const totalSpentRow = this.db.prepare("SELECT COALESCE(SUM(total_piasters), 0) AS total FROM orders WHERE user_id = ? AND status != 'cancelled'").get(targetId);
    const ordersCountRow = this.db.prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id = ?").get(targetId);
    const recentOrders = this.listUserPurchaseHistory(targetId, 5);
    const recentDeposits = this.userDepositLedger(targetId, 5);

    return {
      ...user,
      balance,
      total_recharged: Number(totalRechargedRow?.total || 0),
      total_spent: Number(totalSpentRow?.total || 0),
      order_count: Number(ordersCountRow?.count || 0),
      recentOrders,
      recentDeposits,
    };
  }

  balance(userId) {
    const id = safeTelegramId(userId, "User ID");
    const row = this.db.prepare("SELECT COALESCE(SUM(amount_piasters), 0) AS balance FROM ledger WHERE user_id = ?").get(id);
    return Number(row?.balance || 0);
  }

  ledger(userId, limit = 10) {
    return this.db.prepare(`
      SELECT * FROM ledger
      WHERE user_id = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(safeTelegramId(userId, "User ID"), Math.max(1, Math.min(50, Number(limit || 10))));
  }

  adminCreditUser(adminId, userId, amountPiasters, note = "") {
    const admin = this.assertSuperAdmin(adminId);
    const user = safeTelegramId(userId, "User ID");
    const amount = assertPositivePiasters(amountPiasters, "Credit");
    if (!this.getUser(user)) this.ensureUser({ id: user });
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
      VALUES (?, 'admin_credit', ?, 'admin', ?, ?, ?, ?)
    `).run(user, amount, admin, `admin-credit:${admin}:${user}:${at}:${crypto.randomBytes(4).toString("hex")}`, cleanText(note || "Admin credit", 200), at);
    return this.balance(user);
  }

  adminZeroBalance(adminId, userId) {
    const admin = this.assertSuperAdmin(adminId);
    const user = safeTelegramId(userId, "User ID");
    const current = this.balance(user);
    if (current === 0) return 0;
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
      VALUES (?, 'admin_zero', ?, 'admin', ?, ?, 'Admin zero balance', ?)
    `).run(user, -current, admin, `admin-zero:${admin}:${user}:${at}`, at);
    return this.balance(user);
  }

  getState(userId) {
    const row = this.db.prepare("SELECT * FROM conversation_state WHERE user_id = ?").get(String(userId));
    if (!row) return null;
    return { state: row.state, data: parseJson(row.data_json, {}) };
  }

  setState(userId, state, data = {}) {
    const id = safeTelegramId(userId, "User ID");
    this.db.prepare(`
      INSERT INTO conversation_state (user_id, state, data_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        state = excluded.state,
        data_json = excluded.data_json,
        updated_at = excluded.updated_at
    `).run(id, state, json(data), nowIso());
  }

  clearState(userId) {
    this.db.prepare("DELETE FROM conversation_state WHERE user_id = ?").run(String(userId));
  }

  async createTopup(userId, amountPiasters) {
    const id = safeTelegramId(userId, "User ID");
    const amount = assertTopupAmount(amountPiasters);
    if (!this.cashupClient) throw new Error("Payment provider is not configured.");
    const ref = orderRef("TOPUP");
    const data = await this.cashupClient.createPaymentIntent({
      productName: `${process.env.STORE_BRAND_NAME || "AI Studio bot"} wallet top-up`,
      amount: amount / 100,
      orderId: ref,
    });
    const paymentIntentId = data.payment_intent_id || data.paymentIntentId || data.id;
    if (!paymentIntentId) throw new Error("Payment provider did not return an ID.");
    const at = nowIso();
    const result = this.db.prepare(`
      INSERT INTO topups (
        user_id, amount_piasters, provider_order_id, payment_intent_id, status,
        receiver_number, instructions, raw_response_json, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `).run(
      id,
      amount,
      ref,
      String(paymentIntentId),
      cleanText(data.receiverNumber || data.receiver_number || "", 120),
      cleanText(data.instructions || "", 1000),
      json(data),
      at,
      at
    );
    return this.getTopup(result.lastInsertRowid);
  }

  getTopup(topupId) {
    return this.db.prepare("SELECT * FROM topups WHERE id = ?").get(Number(topupId)) || null;
  }

  async validateTopup(userId, topupId, senderIdentifier) {
    const id = safeTelegramId(userId, "User ID");
    const topup = this.getTopup(topupId);
    if (!topup || topup.user_id !== id) throw new Error("Top-up request was not found.");
    if (topup.status === "succeeded") {
      return { ok: true, alreadyCredited: true, topup, balance: this.balance(id) };
    }
    if (topup.status !== "pending") throw new Error("This top-up is no longer pending.");
    if (!this.cashupClient) throw new Error("Payment provider is not configured.");
    const sender = cleanText(senderIdentifier, 180);
    if (!sender) throw new Error("Send the sender number or name.");

    let data;
    try {
      data = await this.cashupClient.validatePaymentIntent(topup.payment_intent_id, sender);
    } catch (error) {
      this.db.prepare(`
        UPDATE topups
        SET sender_identifier = ?, validate_attempts = validate_attempts + 1, last_error = ?, updated_at = ?
        WHERE id = ?
      `).run(sender, cleanText(error.message, 500), nowIso(), topup.id);
      return { ok: false, topup: this.getTopup(topup.id), error: error.message || "Payment not found yet." };
    }

    const succeeded = data?.success === true || data?.status === "succeeded";
    if (!succeeded) {
      this.db.prepare(`
        UPDATE topups
        SET sender_identifier = ?, validate_attempts = validate_attempts + 1, last_error = ?, raw_response_json = ?, updated_at = ?
        WHERE id = ?
      `).run(sender, cleanText(data?.message || "Payment not found yet.", 500), json(data), nowIso(), topup.id);
      return { ok: false, topup: this.getTopup(topup.id), error: data?.message || "Payment not found yet." };
    }

    this.db.transaction(() => {
      const fresh = this.getTopup(topup.id);
      if (fresh.status === "succeeded") return;
      const at = nowIso();
      this.db.prepare(`
        UPDATE topups
        SET status = 'succeeded', sender_identifier = ?, validate_attempts = validate_attempts + 1,
          last_error = '', raw_response_json = ?, updated_at = ?
        WHERE id = ?
      `).run(sender, json(data), at, topup.id);
      this.db.prepare(`
        INSERT OR IGNORE INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
        VALUES (?, 'topup', ?, 'topup', ?, ?, 'Wallet top-up', ?)
      `).run(id, topup.amount_piasters, String(topup.id), `topup:${topup.payment_intent_id}`, at);
    })();

    return { ok: true, alreadyCredited: false, topup: this.getTopup(topup.id), balance: this.balance(id), payload: data };
  }

  recordSmsTransfer({ trxId, senderPhone = "", senderName = "", amountPiasters, provider = "vodafone_cash", paymentMethod = "wallet", rawMessage = "" }) {
    if (!trxId) throw new Error("Transaction ID (trxId) is required.");
    const cleanTrx = cleanText(trxId, 100);
    const existing = this.db.prepare("SELECT * FROM sms_transfers WHERE trx_id = ?").get(cleanTrx);
    if (existing) {
      return { duplicate: true, transfer: existing };
    }

    if (rawMessage) {
      // Only suppress immediate webhook retries (within 2 minutes) so repeat legitimate transfers
      // of the same amount from the same sender (whose SMS has no balance/ref) are never blocked later.
      const dedupSince = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const existingMsg = this.db.prepare(`
        SELECT * FROM sms_transfers
        WHERE raw_message = ? AND received_at >= ?
        ORDER BY id DESC LIMIT 1
      `).get(cleanText(rawMessage, 2000), dedupSince);
      if (existingMsg) {
        return { duplicate: true, transfer: existingMsg };
      }
    }

    const normPhone = normalizePhoneNumber(senderPhone);
    const normName = normalizeSenderName(senderName);
    const amount = Number(amountPiasters);
    if (!Number.isInteger(amount) || amount <= 0) throw new Error("Valid amount in piasters is required.");
    const at = nowIso();

    const result = this.db.prepare(`
      INSERT INTO sms_transfers (trx_id, sender_phone, sender_name, amount_piasters, provider, payment_method, raw_message, status, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'unclaimed', ?)
    `).run(cleanTrx, normPhone, normName, amount, cleanText(provider, 30), cleanText(paymentMethod, 30), cleanText(rawMessage, 2000), at);

    const transfer = this.db.prepare("SELECT * FROM sms_transfers WHERE id = ?").get(result.lastInsertRowid);
    return { duplicate: false, transfer };
  }

  getSmsTransferByTrxId(trxId) {
    return this.db.prepare("SELECT * FROM sms_transfers WHERE trx_id = ?").get(cleanText(trxId, 100)) || null;
  }

  getLastSenderPhone(userId) {
    try {
      const user = safeTelegramId(userId, "User ID");
      const row = this.db.prepare(`
        SELECT sender_identifier FROM topups
        WHERE user_id = ? AND status = 'succeeded' AND sender_identifier != '' AND instructions = 'wallet'
        ORDER BY id DESC LIMIT 1
      `).get(user);
      return row ? normalizePhoneNumber(row.sender_identifier) : "";
    } catch {
      return "";
    }
  }

  createAutoTopup(userId, amountPiasters, paymentMethod = "wallet", receiverNumber = "", senderIdentifier = "", rawResponseJson = "") {
    const user = safeTelegramId(userId, "User ID");
    const amount = assertTopupAmount(amountPiasters, Boolean(rawResponseJson));
    if (!this.getUser(user)) this.ensureUser({ id: user });

    // Anti-spam / anti-brute-force: limit pending auto topups per user in the active window
    const windowMin = Number(process.env.AUTO_TOPUP_EXPIRY_MINUTES || 30);
    const activeSince = new Date(Date.now() - windowMin * 60 * 1000).toISOString();
    const recentPendingCount = Number(this.db.prepare(`
      SELECT COUNT(*) AS c FROM topups
      WHERE user_id = ? AND status = 'pending' AND created_at >= ?
    `).get(user, activeSince)?.c || 0);
    if (recentPendingCount >= 10) {
      throw new Error("لديك عدد كبير من طلبات الشحن المعلقة حالياً. يرجى إكمال أحد الطلبات الحالية أو الانتظار قليلاً.");
    }

    const at = nowIso();
    const orderId = orderRef("TOPUP");
    const paymentIntentId = `auto_${crypto.randomBytes(8).toString("hex")}`;

    // Auto-populate sender_identifier from previous successful topup if not explicitly provided
    let cleanSenderIdentifier = cleanText(senderIdentifier, 100);
    if (!cleanSenderIdentifier && paymentMethod === "wallet") {
      cleanSenderIdentifier = this.getLastSenderPhone(user);
    }

    const result = this.db.prepare(`
      INSERT INTO topups (
        user_id, amount_piasters, provider_order_id, payment_intent_id,
        status, receiver_number, instructions, sender_identifier, raw_response_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run(user, amount, orderId, paymentIntentId, cleanText(receiverNumber, 50), cleanText(paymentMethod, 50), cleanSenderIdentifier, cleanText(rawResponseJson, 4000), at, at);

    let topup = this.getTopup(result.lastInsertRowid);

    // Auto-Claim transfers that arrived up to 5 minutes BEFORE topup creation
    if (cleanSenderIdentifier && paymentMethod === "wallet") {
      const normPhone = normalizePhoneNumber(cleanSenderIdentifier);
      const cleanRaw = cleanSenderIdentifier.replace(/[^\w-]/g, "");
      const windowBeforeMinutes = Number(process.env.AUTO_TOPUP_WINDOW_BEFORE_MINUTES || 5);
      const minReceivedAt = new Date(new Date(at).getTime() - windowBeforeMinutes * 60 * 1000).toISOString();
      const maxReceivedAt = new Date(new Date(at).getTime() + 60 * 1000).toISOString();

      const preTransfer = this.db.prepare(`
        SELECT * FROM sms_transfers
        WHERE status = 'unclaimed'
          AND claimed_by_user_id IS NULL
          AND sender_phone != ''
          AND sender_phone = ?
          AND amount_piasters = ?
          AND received_at >= ?
          AND received_at <= ?
        ORDER BY id DESC
        LIMIT 1
      `).get(normPhone, amount, minReceivedAt, maxReceivedAt);

      if (preTransfer) {
        try {
          const claimResult = this.autoClaimSmsTopup(topup, preTransfer);
          if (claimResult.ok) {
            topup = { ...claimResult.topup, autoClaimed: true, balance: claimResult.balance, transfer: claimResult.transfer };
          }
        } catch (err) {
          console.warn("[StoreService] Pre-arrival auto-claim skipped:", err.message);
        }
      }
    }

    return topup;
  }

  verifyAndClaimSmsTopup(userId, topupId, senderPhone) {
    const user = safeTelegramId(userId, "User ID");
    const topup = this.getTopup(topupId);
    if (!topup || topup.user_id !== user) {
      throw new Error("طلب الشحن غير موجود.");
    }
    if (topup.status === "succeeded") {
      return { ok: true, alreadyCredited: true, topup, balance: this.balance(user) };
    }
    if (topup.status !== "pending") {
      throw new Error("طلب الشحن هذا لم يعد معلقاً (تم إلغاؤه أو معالجته مسبقاً).");
    }

    if (Number(topup.validate_attempts || 0) >= 20) {
      throw new Error("تم تجاوز الحد الأقصى للمحاولات. يرجى التواصل مع الدعم الفني.");
    }

    const cleanInput = cleanText(senderPhone, 100);
    const normSender = normalizePhoneNumber(cleanInput);
    const isValidEgyptianMobile = /^01[0125]\d{8}$/.test(normSender);
    if (!isValidEgyptianMobile) {
      throw new Error("يرجى إدخال رقم الموبايل المحوَّل منه فقط بشكل صحيح (مثال: 01012345678).");
    }

    // Save sender phone number and increment attempts
    this.db.prepare(`
      UPDATE topups
      SET sender_identifier = ?, validate_attempts = validate_attempts + 1, updated_at = ?
      WHERE id = ?
    `).run(normSender, nowIso(), topup.id);

    // Look for matching unclaimed SMS transfer strictly by sender phone number:
    // Window: from 5 minutes BEFORE topup creation (or AUTO_TOPUP_WINDOW_BEFORE_MINUTES)
    // up to AUTO_TOPUP_EXPIRY_MINUTES after topup creation
    const windowBeforeMinutes = Number(process.env.AUTO_TOPUP_WINDOW_BEFORE_MINUTES || 5);
    const windowMinutes = Number(process.env.AUTO_TOPUP_EXPIRY_MINUTES || 30);
    const minReceivedAt = new Date(new Date(topup.created_at).getTime() - windowBeforeMinutes * 60 * 1000).toISOString();
    const maxReceivedAt = new Date(new Date(topup.created_at).getTime() + windowMinutes * 60 * 1000).toISOString();

    const transfer = this.db.prepare(`
      SELECT * FROM sms_transfers
      WHERE status = 'unclaimed'
        AND claimed_by_user_id IS NULL
        AND sender_phone != ''
        AND sender_phone = ?
        AND amount_piasters = ?
        AND received_at >= ?
        AND received_at <= ?
      ORDER BY id DESC
      LIMIT 1
    `).get(normSender, topup.amount_piasters, minReceivedAt, maxReceivedAt);

    if (!transfer) {
      this.db.prepare(`
        UPDATE topups
        SET last_error = 'لم يتم العثور على تحويل مطابق حتى الآن', updated_at = ?
        WHERE id = ?
      `).run(nowIso(), topup.id);
      return {
        ok: false,
        topup: this.getTopup(topup.id),
        error: "لم يتم العثور على تحويل مطابق بهذا الرقم والمبلغ حتى الآن. يرجى التأكد من إتمام التحويل أو الانتظار ثوانٍ لإعادة المحاولة."
      };
    }

    // Atomic transaction to claim transfer and credit user balance
    let claimedTransfer = null;
    this.db.transaction(() => {
      // Re-verify transfer is still unclaimed inside transaction lock
      const freshTransfer = this.db.prepare(`
        SELECT * FROM sms_transfers
        WHERE id = ? AND status = 'unclaimed' AND claimed_by_user_id IS NULL
      `).get(transfer.id);

      if (!freshTransfer) {
        throw new Error("عذراً، هذا التحويل تم استخدامه بالفعل أو لم يعد متاحاً.");
      }

      const freshTopup = this.getTopup(topup.id);
      if (freshTopup.status === "succeeded") return;

      const at = nowIso();

      // 1. Mark transfer as claimed
      this.db.prepare(`
        UPDATE sms_transfers
        SET status = 'claimed', claimed_by_user_id = ?, claimed_topup_id = ?, claimed_at = ?
        WHERE id = ?
      `).run(user, topup.id, at, transfer.id);

      // 2. Mark topup as succeeded
      this.db.prepare(`
        UPDATE topups
        SET status = 'succeeded', last_error = '', updated_at = ?
        WHERE id = ?
      `).run(at, topup.id);

      // 3. Credit ledger with strict unique idempotency key
      this.db.prepare(`
        INSERT INTO ledger (
          user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at
        ) VALUES (?, 'topup', ?, 'sms_transfer', ?, ?, ?, ?)
      `).run(
        user,
        topup.amount_piasters,
        String(transfer.id),
        `sms_topup:${transfer.trx_id}`,
        `شحن رصيد آلي عبر المحفظة (${transfer.trx_id})`,
        at
      );

      claimedTransfer = this.db.prepare("SELECT * FROM sms_transfers WHERE id = ?").get(transfer.id);
    })();

    return {
      ok: true,
      alreadyCredited: false,
      transfer: claimedTransfer || transfer,
      topup: this.getTopup(topup.id),
      balance: this.balance(user),
    };
  }

  verifyAndClaimInstaPayTopup(userId, topupId, senderNameOrRef) {
    const user = safeTelegramId(userId, "User ID");
    const topup = this.getTopup(topupId);
    if (!topup || topup.user_id !== user) {
      throw new Error("طلب الشحن غير موجود.");
    }
    if (topup.status === "succeeded") {
      return { ok: true, alreadyCredited: true, topup, balance: this.balance(user) };
    }
    if (topup.status !== "pending") {
      throw new Error("طلب الشحن هذا لم يعد معلقاً (تم إلغاؤه أو معالجته مسبقاً).");
    }

    if (Number(topup.validate_attempts || 0) >= 20) {
      throw new Error("تم تجاوز الحد الأقصى للمحاولات (20 محاولة). يرجى التواصل مع الدعم الفني.");
    }

    const cleanInput = cleanText(senderNameOrRef, 120);
    const nameWords = normalizeSenderName(cleanInput).split(" ").filter((w) => w.length >= 2 && /[\p{L}]/u.test(w));
    if (nameWords.length < 2) {
      throw new Error("يرجى إدخال الاسم الثنائي (كلمتين على الأقل) لحسابك المسجل في إنستاباي كما يظهر في التحويل.");
    }

    // Save sender name and increment attempts
    this.db.prepare(`
      UPDATE topups
      SET sender_identifier = ?, validate_attempts = validate_attempts + 1, updated_at = ?
      WHERE id = ?
    `).run(cleanInput, nowIso(), topup.id);

    // Look for matching unclaimed SMS transfer strictly by sender name (two-word minimum):
    const windowMinutes = Number(process.env.AUTO_TOPUP_EXPIRY_MINUTES || 30);
    const minReceivedAt = new Date(new Date(topup.created_at).getTime() - windowMinutes * 60 * 1000).toISOString();
    const maxReceivedAt = new Date(new Date(topup.created_at).getTime() + windowMinutes * 60 * 1000).toISOString();

    const candidates = this.db.prepare(`
      SELECT * FROM sms_transfers
      WHERE status = 'unclaimed'
        AND claimed_by_user_id IS NULL
        AND sender_name != ''
        AND amount_piasters = ?
        AND received_at >= ?
        AND received_at <= ?
      ORDER BY id DESC
    `).all(topup.amount_piasters, minReceivedAt, maxReceivedAt);

    let transfer = null;
    for (const cand of candidates) {
      if (cand.sender_name && isNameMatch(cleanInput, cand.sender_name, { requireTwoWordsIfMulti: true })) {
        transfer = cand;
        break;
      }
    }

    if (!transfer) {
      this.db.prepare(`
        UPDATE topups
        SET last_error = 'لم يتم العثور على تحويل إنستاباي مطابق حتى الآن', updated_at = ?
        WHERE id = ?
      `).run(nowIso(), topup.id);
      return {
        ok: false,
        topup: this.getTopup(topup.id),
        error: "لم يتم العثور على تحويل إنستاباي مطابق بهذا الاسم الثنائي والمبلغ حتى الآن. يرجى التأكد من الاسم كما يظهر في التحويل أو الانتظار ثوانٍ."
      };
    }

    // Atomic transaction to claim transfer and credit user balance
    let claimedTransfer = null;
    this.db.transaction(() => {
      const freshTransfer = this.db.prepare(`
        SELECT * FROM sms_transfers
        WHERE id = ? AND status = 'unclaimed' AND claimed_by_user_id IS NULL
      `).get(transfer.id);

      if (!freshTransfer) {
        throw new Error("عذراً، هذا التحويل تم استخدامه بالفعل أو لم يعد متاحاً.");
      }

      const freshTopup = this.getTopup(topup.id);
      if (freshTopup.status === "succeeded") return;

      const at = nowIso();

      // 1. Mark transfer as claimed
      this.db.prepare(`
        UPDATE sms_transfers
        SET status = 'claimed', claimed_by_user_id = ?, claimed_topup_id = ?, claimed_at = ?
        WHERE id = ?
      `).run(user, topup.id, at, transfer.id);

      // 2. Mark topup as succeeded
      this.db.prepare(`
        UPDATE topups
        SET status = 'succeeded', last_error = '', updated_at = ?
        WHERE id = ?
      `).run(at, topup.id);

      // 3. Credit ledger with strict unique idempotency key
      this.db.prepare(`
        INSERT INTO ledger (
          user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at
        ) VALUES (?, 'topup', ?, 'sms_transfer', ?, ?, ?, ?)
      `).run(
        user,
        topup.amount_piasters,
        String(transfer.id),
        `sms_topup:${transfer.trx_id}`,
        `شحن رصيد آلي عبر إنستاباي (${transfer.trx_id})`,
        at
      );

      claimedTransfer = this.db.prepare("SELECT * FROM sms_transfers WHERE id = ?").get(transfer.id);
    })();

    return {
      ok: true,
      alreadyCredited: false,
      transfer: claimedTransfer || transfer,
      topup: this.getTopup(topup.id),
      balance: this.balance(user),
    };
  }

  verifyAndClaimBinanceTopup(userId, topupId, binanceData = {}) {
    const user = safeTelegramId(userId, "User ID");
    const topup = this.getTopup(topupId);
    if (!topup || topup.user_id !== user) {
      throw new Error("طلب الشحن غير موجود.");
    }
    if (topup.status === "succeeded") {
      return { ok: true, alreadyCredited: true, topup, balance: this.balance(user) };
    }
    if (topup.status !== "pending") {
      throw new Error("طلب الشحن هذا لم يعد معلقاً.");
    }

    const isPaid = binanceData.isPaid || binanceData.orderStatus === "PAID" || binanceData.status === "PAID";
    if (!isPaid) {
      return {
        ok: false,
        topup,
        error: "لم يتم دفع الفاتورة في بايننس حتى الآن. يرجى إتمام الدفع ثم المحاولة مجدداً."
      };
    }

    // Security: verify paid amount matches expected USDT amount when provided by Binance
    const paidUsdtRaw = binanceData.orderAmount ?? binanceData.totalFee ?? null;
    if (paidUsdtRaw !== null && paidUsdtRaw !== undefined && paidUsdtRaw !== "") {
      const paidUsdt = Number(paidUsdtRaw);
      const rate = Number(process.env.BINANCE_USDT_RATE || 50.0);
      const expectedUsdt = (topup.amount_piasters / 100) / (rate > 0 ? rate : 50.0);
      if (!Number.isFinite(paidUsdt) || paidUsdt + 0.02 < expectedUsdt) {
        return {
          ok: false,
          topup,
          error: "المبلغ المدفوع في Binance Pay أقل من المبلغ المطلوب للشحن."
        };
      }
    }

    const txId = binanceData.transactionId || binanceData.merchantTradeNo || topup.provider_order_id;
    const at = nowIso();

    this.db.transaction(() => {
      const freshTopup = this.getTopup(topup.id);
      if (freshTopup.status === "succeeded") return;

      // 1. Mark topup as succeeded
      this.db.prepare(`
        UPDATE topups
        SET status = 'succeeded', raw_response_json = ?, last_error = '', updated_at = ?
        WHERE id = ?
      `).run(json(binanceData), at, topup.id);

      // 2. Credit ledger with strict unique idempotency key
      this.db.prepare(`
        INSERT INTO ledger (
          user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at
        ) VALUES (?, 'topup', ?, 'binance_pay', ?, ?, ?, ?)
      `).run(
        user,
        topup.amount_piasters,
        String(topup.id),
        `binance_topup:${txId}`,
        `شحن رصيد آلي عبر Binance Pay (${txId})`,
        at
      );
    })();

    return {
      ok: true,
      alreadyCredited: false,
      topup: this.getTopup(topup.id),
      balance: this.balance(user),
    };
  }

  /**
   * Called by the SMS webhook server to automatically claim a topup when an SMS arrives.
   * Unlike verifyAndClaimSmsTopup/verifyAndClaimInstaPayTopup, this does NOT increment
   * validate_attempts since it's an automated background process, not a user action.
   */
  autoClaimSmsTopup(pendingTopup, smsTransfer) {
    const user = safeTelegramId(pendingTopup.user_id, "User ID");
    const at = nowIso();
    let claimedTransfer = null;

    this.db.transaction(() => {
      // Re-fetch to ensure atomicity (no double-credits)
      const freshTransfer = this.db.prepare(`
        SELECT * FROM sms_transfers
        WHERE id = ? AND status = 'unclaimed' AND claimed_by_user_id IS NULL
      `).get(smsTransfer.id);

      if (!freshTransfer) {
        throw new Error("هذا التحويل تم استخدامه بالفعل.");
      }

      const freshTopup = this.getTopup(pendingTopup.id);
      if (!freshTopup || freshTopup.status !== "pending") {
        throw new Error("طلب الشحن لم يعد معلقاً.");
      }

      // 1. Mark transfer as claimed
      this.db.prepare(`
        UPDATE sms_transfers
        SET status = 'claimed', claimed_by_user_id = ?, claimed_topup_id = ?, claimed_at = ?
        WHERE id = ?
      `).run(user, pendingTopup.id, at, freshTransfer.id);

      // 2. Mark topup as succeeded + save sender identifier if not already set
      const newIdentifier = freshTopup.sender_identifier ||
        freshTransfer.sender_phone ||
        freshTransfer.sender_name || "";
      this.db.prepare(`
        UPDATE topups
        SET status = 'succeeded', sender_identifier = COALESCE(NULLIF(sender_identifier,''), ?),
            last_error = '', updated_at = ?
        WHERE id = ?
      `).run(newIdentifier, at, pendingTopup.id);

      // 3. Credit ledger (idempotency key prevents double-credit)
      const noteMethod = smsTransfer.provider === "instapay" ? "إنستاباي" : "فودافون كاش";
      this.db.prepare(`
        INSERT INTO ledger (
          user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at
        ) VALUES (?, 'topup', ?, 'sms_transfer', ?, ?, ?, ?)
      `).run(
        user,
        pendingTopup.amount_piasters,
        String(freshTransfer.id),
        `sms_topup:${freshTransfer.trx_id}`,
        `شحن رصيد آلي عبر ${noteMethod} (${freshTransfer.trx_id})`,
        at
      );

      claimedTransfer = freshTransfer;
    })();

    return {
      ok: true,
      transfer: claimedTransfer,
      topup: this.getTopup(pendingTopup.id),
      balance: this.balance(user),
    };
  }


  findPendingTopupForSms(senderPhone, amountPiasters, receivedAt = nowIso(), senderName = "") {
    const normPhone = normalizePhoneNumber(senderPhone);
    const amount = Number(amountPiasters);
    const windowMinutes = Number(process.env.AUTO_TOPUP_EXPIRY_MINUTES || 30);
    const windowBeforeMinutes = Number(process.env.AUTO_TOPUP_WINDOW_BEFORE_MINUTES || 5);

    // Look for topups created within [receivedAt - windowMinutes, receivedAt + windowBeforeMinutes]
    // i.e. SMS arrived up to 5 minutes BEFORE the topup was created, or up to 30 minutes AFTER
    const minCreatedAt = new Date(new Date(receivedAt).getTime() - windowMinutes * 60 * 1000).toISOString();
    const maxCreatedAt = new Date(new Date(receivedAt).getTime() + windowBeforeMinutes * 60 * 1000).toISOString();

    const pendingTopups = this.db.prepare(`
      SELECT * FROM topups
      WHERE status = 'pending'
        AND amount_piasters = ?
        AND created_at >= ?
        AND created_at <= ?
      ORDER BY id DESC
    `).all(amount, minCreatedAt, maxCreatedAt);

    for (const pt of pendingTopups) {
      const candidatePhone = pt.sender_identifier
        ? normalizePhoneNumber(pt.sender_identifier)
        : this.getLastSenderPhone(pt.user_id);

      if (normPhone && candidatePhone) {
        if (candidatePhone === normPhone) {
          return pt;
        }
      }
      if (senderName && pt.sender_identifier && isNameMatch(pt.sender_identifier, senderName, { requireTwoWordsIfMulti: true })) {
        return pt;
      }
    }

    return null;
  }

  /**
   * Finds an existing pending topup for a user with the same amount and payment method.
   * Used to avoid creating duplicate topup requests and redirect user to the existing one.
   */
  findExistingPendingTopup(userId, amountPiasters, paymentMethod) {
    const user = safeTelegramId(userId, "User ID");
    const amount = Number(amountPiasters);
    const method = cleanText(paymentMethod, 50).toLowerCase();
    // Only look at topups created within the last expiry window (default 30 minutes)
    const windowMinutes = Number(process.env.AUTO_TOPUP_EXPIRY_MINUTES || 30);
    const minCreatedAt = new Date(Date.now() - windowMinutes * 60 * 1000).toISOString();
    return this.db.prepare(`
      SELECT * FROM topups
      WHERE user_id = ?
        AND amount_piasters = ?
        AND instructions = ?
        AND status = 'pending'
        AND created_at >= ?
      ORDER BY id DESC
      LIMIT 1
    `).get(user, amount, method, minCreatedAt) || null;
  }

  userDepositLedger(userId, limit = 20) {
    return this.db.prepare(`
      SELECT * FROM ledger
      WHERE user_id = ? AND amount_piasters > 0
      ORDER BY id DESC
      LIMIT ?
    `).all(safeTelegramId(userId, "User ID"), Math.max(1, Math.min(50, Number(limit || 20))));
  }

  listRecentSmsTransfers(limit = 20) {
    return this.db.prepare(`
      SELECT * FROM sms_transfers
      ORDER BY id DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(100, Number(limit) || 20)));
  }

  createManualTopup(userId, paymentMethod, amountPiasters, note = "") {
    const user = safeTelegramId(userId, "User ID");
    const method = cleanText(paymentMethod, 20).toLowerCase();
    if (!MANUAL_PAYMENT_METHODS.has(method)) throw new Error("Unsupported manual payment method.");
    const amount = assertTopupAmount(amountPiasters, Boolean(note));
    if (!this.getUser(user)) this.ensureUser({ id: user });
    const at = nowIso();
    const result = this.db.prepare(`
      INSERT INTO manual_topups (user_id, payment_method, amount_piasters, status, reviewer_note, created_at, updated_at)
      VALUES (?, ?, ?, 'awaiting_proof', ?, ?, ?)
    `).run(user, method, amount, cleanText(note, 2000), at, at);
    return this.getManualTopup(result.lastInsertRowid);
  }

  getManualTopup(topupId) {
    return this.db.prepare("SELECT * FROM manual_topups WHERE id = ?").get(Number(topupId)) || null;
  }

  submitManualTopupProof(userId, topupId, proof = {}) {
    const user = safeTelegramId(userId, "User ID");
    const topup = this.getManualTopup(topupId);
    if (!topup || topup.user_id !== user) throw new Error("Manual top-up request was not found.");
    if (topup.status !== "awaiting_proof") throw new Error("This manual top-up is no longer awaiting a receipt.");
    const kind = cleanText(proof.kind, 20).toLowerCase();
    const fileId = cleanText(proof.fileId, 300);
    if (!["photo", "document"].includes(kind) || !fileId) throw new Error("Send a valid receipt image or document.");
    const at = nowIso();
    this.db.prepare(`
      UPDATE manual_topups
      SET status = 'proof_submitted', proof_kind = ?, proof_file_id = ?, submitted_at = ?, updated_at = ?
      WHERE id = ?
    `).run(kind, fileId, at, at, topup.id);
    return this.getManualTopup(topup.id);
  }

  approveManualTopup(adminId, topupId) {
    const admin = this.assertSuperAdmin(adminId);
    const id = Number(topupId);
    let approved = null;
    this.db.transaction(() => {
      const topup = this.getManualTopup(id);
      if (!topup) throw new Error("Manual top-up request was not found.");
      if (topup.status === "approved") {
        approved = { topup, alreadyApproved: true, balance: this.balance(topup.user_id) };
        return;
      }
      if (topup.status !== "proof_submitted") throw new Error("This receipt is not awaiting approval.");
      const at = nowIso();
      this.db.prepare(`
        INSERT OR IGNORE INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
        VALUES (?, 'manual_topup', ?, 'manual_topup', ?, ?, ?, ?)
      `).run(
        topup.user_id,
        topup.amount_piasters,
        String(topup.id),
        `manual-topup:${topup.id}`,
        `Manual ${topup.payment_method} top-up approved`,
        at
      );
      this.db.prepare(`
        UPDATE manual_topups
        SET status = 'approved', reviewed_by = ?, updated_at = ?
        WHERE id = ?
      `).run(admin, at, topup.id);
      const fresh = this.getManualTopup(topup.id);
      approved = { topup: fresh, alreadyApproved: false, balance: this.balance(fresh.user_id) };
    })();
    return approved;
  }

  rejectManualTopup(adminId, topupId, note = "") {
    const admin = this.assertSuperAdmin(adminId);
    const topup = this.getManualTopup(topupId);
    if (!topup) throw new Error("Manual top-up request was not found.");
    if (topup.status !== "proof_submitted") throw new Error("This receipt is not awaiting approval.");
    const at = nowIso();
    this.db.prepare(`
      UPDATE manual_topups
      SET status = 'rejected', reviewed_by = ?, reviewer_note = ?, updated_at = ?
      WHERE id = ?
    `).run(admin, cleanText(note || "Receipt could not be verified.", 500), at, topup.id);
    return this.getManualTopup(topup.id);
  }

  createProduct(merchantId, input = {}) {
    const mid = safeTelegramId(merchantId, "Merchant ID");
    if (!this.isActiveMerchant(mid) && !this.isSuperAdmin(mid)) throw new Error("Merchant is not active.");
    const fulfillmentType = cleanText(input.fulfillmentType || input.fulfillment_type, 40);
    if (!FULFILLMENT_TYPES.has(fulfillmentType)) throw new Error("Unsupported fulfillment type.");
    const status = cleanText(input.status || (fulfillmentType === "ready_stock" ? "draft" : "active"), 20);
    if (!["active", "paused", "draft"].includes(status)) throw new Error("Invalid product status.");
    const title = cleanText(input.title, 180);
    if (!title) throw new Error("Product title is required.");
    const price = assertPositivePiasters(input.pricePiasters || input.price_piasters, "Product price");
    const at = nowIso();
    const result = this.db.prepare(`
      INSERT INTO products (
        merchant_id, title, category, description, price_piasters, fulfillment_type,
        status, delivery_template_json, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      mid,
      title,
      cleanText(input.category || "Digital", 120),
      cleanText(input.description || "", 1200),
      price,
      fulfillmentType,
      status,
      json(input.deliveryTemplate || {}),
      at,
      at
    );
    return this.getProduct(result.lastInsertRowid);
  }

  getProduct(productId) {
    return this.db.prepare(`
      SELECT p.*,
        m.display_name AS merchant_display_name,
        (SELECT COUNT(*) FROM stock_items s WHERE s.product_id = p.id AND s.status = 'available') AS available_stock
      FROM products p
      LEFT JOIN merchants m ON m.telegram_id = p.merchant_id
      WHERE p.id = ?
    `).get(Number(productId)) || null;
  }

  listProducts(options = {}) {
    const status = options.status ? cleanText(options.status, 20) : "";
    const where = status ? "WHERE p.status = ?" : "WHERE p.status != 'archived'";
    const params = status ? [status] : [];
    return this.db.prepare(`
      SELECT p.*,
        m.display_name AS merchant_display_name,
        (SELECT COUNT(*) FROM stock_items s WHERE s.product_id = p.id AND s.status = 'available') AS available_stock
      FROM products p
      LEFT JOIN merchants m ON m.telegram_id = p.merchant_id
      ${where}
      ORDER BY p.status ASC, p.created_at DESC
    `).all(...params);
  }

  listMerchantProducts(merchantId) {
    return this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM stock_items s WHERE s.product_id = p.id AND s.status = 'available') AS available_stock
      FROM products p
      WHERE p.merchant_id = ? AND p.status != 'archived'
      ORDER BY p.status ASC, p.created_at DESC
    `).all(safeTelegramId(merchantId, "Merchant ID"));
  }

  searchProducts(query) {
    const q = `%${String(query || "").trim()}%`;
    return this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM stock_items s WHERE s.product_id = p.id AND s.status = 'available') AS available_stock
      FROM products p
      WHERE p.status = 'active' AND (p.title LIKE ? OR p.category LIKE ? OR p.description LIKE ?)
      ORDER BY p.created_at DESC
      LIMIT 20
    `).all(q, q, q);
  }

  setProductStatus(merchantId, productId, status) {
    if (!["active", "paused", "draft"].includes(status)) throw new Error("Invalid product status.");
    const { product } = this.assertProductManager(merchantId, productId);
    this.db.prepare("UPDATE products SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), product.id);
    return this.getProduct(product.id);
  }

  updateProductPrice(merchantId, productId, pricePiasters) {
    const { product } = this.assertProductManager(merchantId, productId);
    const price = assertPositivePiasters(pricePiasters, "Product price");
    this.db.prepare("UPDATE products SET price_piasters = ?, updated_at = ? WHERE id = ?").run(price, nowIso(), product.id);
    return this.getProduct(product.id);
  }

  updateProductDetails(merchantId, productId, updates = {}) {
    const { product } = this.assertProductManager(merchantId, productId);
    const title = updates.title !== undefined ? cleanText(updates.title, 180) : product.title;
    if (!title) throw new Error("اسم المنتج لا يمكن أن يكون فارغاً.");
    const category = updates.category !== undefined ? cleanText(updates.category, 120) : product.category;
    const description = updates.description !== undefined ? cleanText(updates.description, 2000) : product.description;
    const pricePiasters = updates.pricePiasters !== undefined
      ? assertPositivePiasters(updates.pricePiasters, "Product price")
      : product.price_piasters;
    this.db.prepare(`
      UPDATE products
      SET title = ?, category = ?, description = ?, price_piasters = ?, updated_at = ?
      WHERE id = ?
    `).run(title, category || "Digital", description, pricePiasters, nowIso(), product.id);
    return this.getProduct(product.id);
  }

  isDiscountActive(product) {
    if (!product) return false;
    const discPrice = Number(product.discount_price_piasters || 0);
    const origPrice = Number(product.price_piasters || 0);
    if (!discPrice || discPrice <= 0 || discPrice >= origPrice) return false;
    if (!product.discount_ends_at) return false;
    const endsMs = new Date(product.discount_ends_at).getTime();
    return Number.isFinite(endsMs) && endsMs > Date.now();
  }

  setProductDiscount(merchantId, productId, discountPricePiasters, durationHours) {
    const { product } = this.assertProductManager(merchantId, productId);
    const discPrice = assertPositivePiasters(discountPricePiasters, "Discount price");
    if (discPrice >= Number(product.price_piasters)) {
      throw new Error("سعر الخصم يجب أن يكون أقل من السعر الأصلي للمنتج.");
    }
    const hours = Number(durationHours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 365) {
      throw new Error("مدة الخصم يجب أن تكون عدداً صحيحاً من الساعات (مثال: 24 أو 48).");
    }
    const endsAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    this.db.prepare(`
      UPDATE products
      SET discount_price_piasters = ?, discount_ends_at = ?, updated_at = ?
      WHERE id = ?
    `).run(discPrice, endsAt, nowIso(), product.id);
    return this.getProduct(product.id);
  }

  clearProductDiscount(merchantId, productId) {
    const { product } = this.assertProductManager(merchantId, productId);
    this.db.prepare(`
      UPDATE products
      SET discount_price_piasters = NULL, discount_ends_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(nowIso(), product.id);
    return this.getProduct(product.id);
  }

  getWeeklySoldCount(productId) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const row = this.db.prepare(`
      SELECT COALESCE(SUM(quantity), 0) AS sold
      FROM orders
      WHERE product_id = ? AND status != 'cancelled' AND created_at >= ?
    `).get(Number(productId), sevenDaysAgo);
    return Number(row?.sold || 0);
  }

  addStock(merchantId, productId, items = []) {
    const { product } = this.assertProductManager(merchantId, productId);
    if (product.fulfillment_type !== "ready_stock") throw new Error("Only ready-stock products can receive stock.");
    const cleanItems = items.map((item) => cleanText(item, 4000)).filter(Boolean);
    if (!cleanItems.length) throw new Error("Send at least one stock item.");
    const at = nowIso();
    const insert = this.db.prepare(`
      INSERT INTO stock_items (product_id, encrypted_payload, status, created_at, updated_at)
      VALUES (?, ?, 'available', ?, ?)
    `);
    const tx = this.db.transaction(() => {
      for (const item of cleanItems) insert.run(product.id, this.secretBox.encrypt(item), at, at);
      this.db.prepare("UPDATE products SET status = 'active', updated_at = ? WHERE id = ?").run(at, product.id);
    });
    tx();
    return { added: cleanItems.length, product: this.getProduct(product.id) };
  }

  listAvailableStock(merchantId, productId, options = {}) {
    const { product } = this.assertProductManager(merchantId, productId);
    if (product.fulfillment_type !== "ready_stock") {
      throw new Error("Only ready-stock products have stock.");
    }
    const limit = Math.max(1, Math.min(20, Number(options.limit || 5)));
    const offset = Math.max(0, Number(options.offset || 0));
    const total = Number(this.db.prepare("SELECT COUNT(*) AS c FROM stock_items WHERE product_id = ? AND status = 'available'").get(product.id)?.c || 0);
    const rows = this.db.prepare(`
      SELECT id, product_id, encrypted_payload, status, created_at
      FROM stock_items
      WHERE product_id = ? AND status = 'available'
      ORDER BY id ASC
      LIMIT ? OFFSET ?
    `).all(product.id, limit, offset);
    const items = rows.map((row) => ({
      id: row.id,
      product_id: row.product_id,
      payload: this.secretBox.decrypt(row.encrypted_payload),
      status: row.status,
      created_at: row.created_at,
    }));
    return { product, total, items };
  }

  deleteStockItem(merchantId, productId, stockItemId) {
    const { product } = this.assertProductManager(merchantId, productId);
    if (product.fulfillment_type !== "ready_stock") {
      throw new Error("Only ready-stock products have stock.");
    }
    const id = Number(stockItemId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error("معرف قطعة المخزون غير صحيح.");
    }
    const changes = this.db.prepare("DELETE FROM stock_items WHERE id = ? AND product_id = ? AND status = 'available'").run(id, product.id).changes;
    return { deleted: changes > 0, deletedId: id, product: this.getProduct(product.id) };
  }

  clearAvailableStock(merchantId, productId) {
    const { product } = this.assertProductManager(merchantId, productId);
    if (product.fulfillment_type !== "ready_stock") throw new Error("Only ready-stock products have stock.");
    return this.db.prepare("DELETE FROM stock_items WHERE product_id = ? AND status = 'available'").run(product.id).changes;
  }

  deleteProduct(merchantId, productId) {
    const { product } = this.assertProductManager(merchantId, productId);
    this.db.prepare("UPDATE products SET status = 'archived', updated_at = ? WHERE id = ?").run(nowIso(), product.id);
    return this.getProduct(product.id);
  }

  hardDeleteProduct(merchantId, productId) {
    const { product } = this.assertProductManager(merchantId, productId);
    const orderCount = Number(this.db.prepare("SELECT COUNT(*) AS c FROM orders WHERE product_id = ?").get(product.id)?.c || 0);
    if (orderCount > 0) {
      this.db.prepare("UPDATE products SET status = 'archived', updated_at = ? WHERE id = ?").run(nowIso(), product.id);
      return { deleted: false, archived: true, product: this.getProduct(product.id) };
    }
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM stock_items WHERE product_id = ?").run(product.id);
      this.db.prepare("DELETE FROM user_price_overrides WHERE product_id = ?").run(product.id);
      this.db.prepare("DELETE FROM products WHERE id = ?").run(product.id);
    })();
    return { deleted: true, archived: false, deletedId: product.id, title: product.title };
  }

  getUserPriceOverride(userId, productId) {
    return this.db.prepare("SELECT * FROM user_price_overrides WHERE user_id = ? AND product_id = ?")
      .get(String(userId), Number(productId)) || null;
  }

  setUserPriceOverride(adminId, userId, productId, pricePiasters, note = "") {
    const admin = this.assertSuperAdmin(adminId);
    const user = safeTelegramId(userId, "User ID");
    const product = this.getProduct(productId);
    if (!product) throw new Error("Product not found.");
    const price = Number(pricePiasters);
    if (!Number.isInteger(price) || price < 0) throw new Error("Price must be a non-negative whole number.");
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO user_price_overrides (user_id, product_id, price_piasters, note, set_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, product_id) DO UPDATE SET
        price_piasters = excluded.price_piasters,
        note = excluded.note,
        set_by = excluded.set_by,
        updated_at = excluded.updated_at
    `).run(user, product.id, price, cleanText(note, 200), admin, at, at);
    return this.getUserPriceOverride(user, product.id);
  }

  effectivePrice(userId, product) {
    const override = userId ? this.getUserPriceOverride(userId, product.id) : null;
    if (override) return Number(override.price_piasters);
    if (this.isDiscountActive(product)) return Number(product.discount_price_piasters);
    return Number(product.price_piasters);
  }

  purchase(userId, productId, options = {}) {
    const user = safeTelegramId(userId, "User ID");
    const product = this.getProduct(productId);
    if (!product || product.status !== "active") return { ok: false, reason: "unavailable" };
    const unitPrice = this.effectivePrice(user, product);
    const quantity = Math.max(1, parseInt(options.quantity, 10) || 1);
    const total = unitPrice * quantity;

    const userInput = cleanText(options.userInput || "", 4000);
    if (product.fulfillment_type === "assisted" && !userInput) {
      return { ok: false, reason: "needs_input", product, quantity };
    }

    return this.db.transaction(() => {
      let stockItems = [];
      let deliveryText = "";
      if (product.fulfillment_type === "ready_stock") {
        stockItems = this.db.prepare(`
          SELECT * FROM stock_items
          WHERE product_id = ? AND status = 'available'
          ORDER BY id ASC
          LIMIT ?
        `).all(product.id, quantity);
        if (stockItems.length < quantity) {
          return { ok: false, reason: "sold_out", available: stockItems.length, requested: quantity };
        }
        if (quantity === 1) {
          deliveryText = this.secretBox.decrypt(stockItems[0].encrypted_payload);
        } else {
          deliveryText = stockItems
            .map((item, idx) => `🔹 **[القطعة رقم ${idx + 1}]**:\n${this.secretBox.decrypt(item.encrypted_payload)}`)
            .join("\n\n━━━━━━━━━━━━━━━━━━━━\n\n");
        }
      }

      const currentBalance = this.balance(user);
      if (currentBalance < total) {
        return { ok: false, reason: "insufficient_balance", balance: currentBalance, price: total, unitPrice, quantity };
      }

      const ref = orderRef("ORD");
      const at = nowIso();
      const status = product.fulfillment_type === "ready_stock" ? "completed" : "awaiting_delivery";
      const result = this.db.prepare(`
        INSERT INTO orders (
          order_ref, user_id, merchant_id, product_id, quantity, unit_price_piasters,
          total_piasters, fulfillment_type, status, stock_item_id, user_input_encrypted,
          delivery_encrypted, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ref,
        user,
        product.merchant_id,
        product.id,
        quantity,
        unitPrice,
        total,
        product.fulfillment_type,
        status,
        stockItems[0]?.id || null,
        userInput ? this.secretBox.encrypt(userInput) : "",
        deliveryText ? this.secretBox.encrypt(deliveryText) : "",
        at,
        at
      );
      const orderId = result.lastInsertRowid;
      this.db.prepare(`
        INSERT INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
        VALUES (?, 'purchase', ?, 'order', ?, ?, ?, ?)
      `).run(user, -total, String(orderId), `order:${ref}:purchase`, quantity > 1 ? `${product.title} (x${quantity})` : product.title, at);

      if (stockItems.length > 0) {
        for (const item of stockItems) {
          const changed = this.db.prepare(`
            UPDATE stock_items
            SET status = 'sold', order_id = ?, sold_at = ?, updated_at = ?
            WHERE id = ? AND status = 'available'
          `).run(orderId, at, at, item.id).changes;
          if (!changed) throw new Error("Stock changed during purchase. Try again.");
        }
      }

      const order = this.getOrder(orderId);
      return {
        ok: true,
        order,
        product,
        deliveryText,
        quantity,
        balance: this.balance(user),
      };
    })();
  }

  getOrder(orderId) {
    const row = this.db.prepare(`
      SELECT o.*, p.title AS product_title, p.description AS product_description
      FROM orders o
      LEFT JOIN products p ON p.id = o.product_id
      WHERE o.id = ?
    `).get(Number(orderId));
    if (!row) return null;
    return {
      ...row,
      user_input_text: row.user_input_encrypted ? this.secretBox.decrypt(row.user_input_encrypted) : "",
      delivery_text: row.delivery_encrypted ? this.secretBox.decrypt(row.delivery_encrypted) : "",
    };
  }

  listUserPurchaseHistory(userId, limit = 20) {
    return this.db.prepare(`
      SELECT o.id, o.order_ref, o.product_id, o.total_piasters, o.fulfillment_type,
        o.status, o.created_at, p.title AS product_title
      FROM orders o
      LEFT JOIN products p ON p.id = o.product_id
      WHERE o.user_id = ?
      ORDER BY o.id DESC
      LIMIT ?
    `).all(safeTelegramId(userId, "User ID"), Math.max(1, Math.min(50, Number(limit || 20))));
  }

  listMerchantOrders(merchantId, options = {}) {
    const mid = safeTelegramId(merchantId, "Merchant ID");
    const status = options.status ? cleanText(options.status, 40) : "";
    const whereStatus = status ? "AND o.status = ?" : "";
    const params = status ? [mid, status] : [mid];
    return this.db.prepare(`
      SELECT o.*, p.title AS product_title
      FROM orders o
      LEFT JOIN products p ON p.id = o.product_id
      WHERE o.merchant_id = ? ${whereStatus}
      ORDER BY o.id DESC
      LIMIT ?
    `).all(...params, Math.max(1, Math.min(50, Number(options.limit || 20))));
  }

  deliverOrder(merchantId, orderId, deliveryText) {
    const mid = this.assertActiveStaff(merchantId, "Merchant ID");
    const order = this.getOrder(orderId);
    if (!order || (order.merchant_id !== mid && !this.isSuperAdmin(mid))) throw new Error("Order not found.");
    if (order.status !== "awaiting_delivery") throw new Error("Order is not awaiting delivery.");
    const delivery = cleanText(deliveryText, 4000);
    if (!delivery) throw new Error("Delivery text is required.");
    const at = nowIso();
    this.db.prepare(`
      UPDATE orders
      SET status = 'completed', delivery_encrypted = ?, updated_at = ?
      WHERE id = ?
    `).run(this.secretBox.encrypt(delivery), at, order.id);
    return this.getOrder(order.id);
  }

  merchantStats(merchantId) {
    const mid = safeTelegramId(merchantId, "Merchant ID");
    return this.db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM products WHERE merchant_id = ?) AS product_count,
        (SELECT COUNT(*) FROM orders WHERE merchant_id = ?) AS order_count,
        (SELECT COUNT(*) FROM orders WHERE merchant_id = ? AND status = 'awaiting_delivery') AS pending_delivery,
        (SELECT COALESCE(SUM(total_piasters), 0) FROM orders WHERE merchant_id = ? AND status IN ('completed','awaiting_delivery')) AS gross_piasters
    `).get(mid, mid, mid, mid);
  }

  listAllOrders(options = {}) {
    const limit = Math.max(1, Math.min(50, Number(options.limit || 10)));
    const offset = Math.max(0, Number(options.offset || 0));
    const status = cleanText(options.status || "", 40);

    let whereClause = "";
    let params = [];
    if (status && status !== "all") {
      whereClause = "WHERE o.status = ?";
      params.push(status);
    }

    const countRow = this.db.prepare(`SELECT COUNT(*) AS total FROM orders o ${whereClause}`).get(...params);
    const total = Number(countRow?.total || 0);

    const rows = this.db.prepare(`
      SELECT 
        o.*,
        p.title AS product_title,
        p.category AS product_category,
        u.username,
        u.first_name,
        u.last_name
      FROM orders o
      LEFT JOIN products p ON p.id = o.product_id
      LEFT JOIN users u ON u.telegram_id = o.user_id
      ${whereClause}
      ORDER BY o.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    return { total, orders: rows };
  }

  enrichOrder(order) {
    if (!order) return null;
    const customer = this.getUser(order.user_id);
    const merchant = this.getMerchant(order.merchant_id);
    return {
      ...order,
      customer,
      merchant,
    };
  }

  searchOrder(query) {
    const q = String(query || "").trim();
    if (!q) return null;

    // Check if numeric ID (e.g. #123 or 123)
    const numClean = q.replace(/^#/, "");
    if (/^\d+$/.test(numClean)) {
      const order = this.getOrder(Number(numClean));
      if (order) return this.enrichOrder(order);
    }

    // Check exact order_ref
    const exact = this.db.prepare("SELECT id FROM orders WHERE order_ref = ? COLLATE NOCASE").get(q);
    if (exact) {
      return this.enrichOrder(this.getOrder(exact.id));
    }

    // Check partial order_ref
    const partial = this.db.prepare("SELECT id FROM orders WHERE order_ref LIKE ? ORDER BY id DESC LIMIT 1").get(`%${q}%`);
    if (partial) {
      return this.enrichOrder(this.getOrder(partial.id));
    }

    return null;
  }

  adminRefundOrder(adminId, orderId, reason = "") {
    const admin = this.assertSuperAdmin(adminId);
    const order = this.getOrder(orderId);
    if (!order) throw new Error("الطلب غير موجود.");
    if (order.status === "cancelled") throw new Error("الطلب ملغي ومسترجع بالفعل مسبقاً.");

    const at = nowIso();
    this.db.transaction(() => {
      this.db.prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(at, order.id);
      this.db.prepare(`
        INSERT INTO ledger (user_id, type, amount_piasters, reference_type, reference_id, idempotency_key, note, created_at)
        VALUES (?, 'refund', ?, 'order_refund', ?, ?, ?, ?)
      `).run(
        order.user_id,
        order.total_piasters,
        String(order.id),
        `order-refund:${order.id}:${at}`,
        cleanText(reason || `استرجاع رصيد الطلب #${order.id} بواسطة الإدارة`, 200),
        at
      );
      if (order.stock_item_id || order.id) {
        this.db.prepare("UPDATE stock_items SET status = 'available', order_id = NULL, sold_at = NULL, updated_at = ? WHERE order_id = ?").run(at, order.id);
      }
    })();

    const freshOrder = this.enrichOrder(this.getOrder(order.id));
    const newBalance = this.balance(order.user_id);
    return { order: freshOrder, refunded: true, newBalance };
  }

  platformStats() {
    return {
      users: this.countUsers(),
      merchants: this.db.prepare("SELECT COUNT(*) AS c FROM merchants WHERE status = 'active'").get().c,
      products: this.db.prepare("SELECT COUNT(*) AS c FROM products").get().c,
      orders: this.db.prepare("SELECT COUNT(*) AS c FROM orders").get().c,
      pending: this.db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status = 'awaiting_delivery'").get().c,
      completed: this.db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status = 'completed'").get().c,
      gross: this.db.prepare("SELECT COALESCE(SUM(total_piasters), 0) AS c FROM orders WHERE status IN ('completed','awaiting_delivery')").get().c,
      totalRecharged: this.db.prepare("SELECT COALESCE(SUM(amount_piasters), 0) AS c FROM ledger WHERE amount_piasters > 0").get().c,
      totalUserBalances: this.db.prepare("SELECT COALESCE(SUM(amount_piasters), 0) AS c FROM ledger").get().c,
    };
  }

  getMaintenanceMode() {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get();
    return row ? row.value === "true" : false;
  }

  setMaintenanceMode(enabled) {
    const value = enabled ? "true" : "false";
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES ('maintenance_mode', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(value, at);
    return enabled;
  }
}

module.exports = {
  MANUAL_PAYMENT_METHODS,
  MAX_TOPUP_PIASTERS,
  MIN_TOPUP_PIASTERS,
  StoreService,
  assertTopupAmount,
  cleanText,
  orderRef,
  safeTelegramId,
};
