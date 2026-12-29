"use strict";

const fs = require("fs");
const path = require("path");
const { sleep } = require("./TelegramApi");
const { t } = require("./i18n");
const { BinancePayClient } = require("./BinancePayClient");

const binancePayClient = new BinancePayClient();
const BANNER_PATH = path.join(__dirname, "..", "assets", "store_banner.jpg");

const log = {
  _fmt(level, tag, msg, ctx) {
    const ts = new Date().toISOString();
    const ctxStr = ctx ? ` | ${JSON.stringify(ctx)}` : "";
    return `${ts} [${level}] [${tag}] ${msg}${ctxStr}`;
  },
  info(tag, msg, ctx) { console.log(log._fmt("INFO", tag, msg, ctx)); },
  warn(tag, msg, ctx) { console.warn(log._fmt("WARN", tag, msg, ctx)); },
  error(tag, msg, ctx) { console.error(log._fmt("ERROR", tag, msg, ctx)); },
};

function brandName() {
  return String(process.env.STORE_BRAND_NAME || "AI Studio").trim();
}

function formatDateTime(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    const date = d.toLocaleDateString("ar-EG", { year: "numeric", month: "short", day: "numeric" });
    const time = d.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
    return `${date} - ${time}`;
  } catch {
    return String(isoString).slice(0, 16);
  }
}

function currencyCode() {
  return String(process.env.STORE_CURRENCY_CODE || "EGP").trim().toUpperCase() || "EGP";
}

function formatMoney(piasters) {
  const value = Number(piasters || 0);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const units = Math.floor(abs / 100);
  const cents = abs % 100;
  return `${sign}${units}${cents ? "." + String(cents).padStart(2, "0") : ""} ${currencyCode()}`;
}

function parseMoneyToPiasters(value) {
  const converted = String(value || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
  const raw = converted.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error("⚠️ يرجى إرسال مبلغ صحيح، مثال: 50 أو 50.25");
  const [units, cents = ""] = raw.split(".");
  return Number(units) * 100 + Number(cents.padEnd(2, "0").slice(0, 2));
}

function isEnabled(value) {
  return /^(1|true|yes|on)$/i.test(String(value || ""));
}

function manualPaymentConfig(method) {
  const key = String(method || "").trim().toUpperCase();
  if (!['WALLET', 'BINANCE'].includes(key)) return null;
  const receiver = String(process.env[`MANUAL_${key}_RECEIVER`] || "").trim();
  const instructions = String(process.env[`MANUAL_${key}_INSTRUCTIONS`] || "").trim();
  if (!receiver) return null;
  return {
    method: key.toLowerCase(),
    label: key === 'WALLET' ? 'المحفظة' : 'Binance',
    receiver,
    instructions,
  };
}

function manualPaymentMethods() {
  return ['wallet', 'binance'].map(manualPaymentConfig).filter(Boolean);
}

function topupsEnabled() {
  return isEnabled(process.env.MANUAL_TOPUPS_ENABLED) && manualPaymentMethods().length > 0;
}

function isAutoTopupEnabled() {
  return isEnabled(process.env.AUTO_TOPUP_ENABLED ?? true);
}

function autoTopupReceiver() {
  return String(process.env.AUTO_TOPUP_WALLET_RECEIVER || process.env.MANUAL_WALLET_RECEIVER || "01000000000").trim();
}

function isCommand(text, command) {
  const value = String(text || "").trim();
  if (!value.startsWith("/")) return false;
  return value.split(/\s+/)[0].slice(1).split("@")[0].toLowerCase() === command;
}

function panel(title, lines = []) {
  return [`✨ ${title}`, "━━━━━━━━━━━━━━━━━━━━━━━━", ...lines.filter((line) => line !== null && line !== undefined && line !== "")].join("\n");
}

function displayName(user = {}) {
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (user.username) return `@${user.username}`;
  return String(user.telegram_id || user.id || "مستخدم");
}

function escMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function staffStatus(store, superAdmins, userId) {
  const id = String(userId);
  return {
    isSuperAdmin: store.isSuperAdmin(id),
    isMerchant: store.isActiveMerchant(id),
  };
}

function adminContactUrl() {
  const url = String(process.env.ADMIN_PAGE_LINK || process.env.ADMIN_CONTACT_URL || process.env.ADMIN_LINK || "").trim();
  if (url) {
    if (url.startsWith("http://") || url.startsWith("https://")) return url;
    return `https://t.me/${url.replace(/^@/, "")}`;
  }
  const username = String(process.env.ADMIN_USERNAME || "").trim().replace(/^@/, "");
  if (username && username !== "your_admin_username") return `https://t.me/${username}`;
  return null;
}

function adminContactButton(label = "📞 التواصل مع الأدمن") {
  const url = adminContactUrl();
  if (url) return { text: label, url };
  return { text: label, callback_data: "main:contact_admin" };
}

function mandatorySubscriptionsConfig() {
  const items = [];
  const defs = [
    { key: "REQUIRED_CHANNEL_1", linkKey: "REQUIRED_CHANNEL_1_LINK", labelAr: "📢 الانضمام للقناة الأولى", labelEn: "📢 Join Channel 1" },
    { key: "REQUIRED_CHANNEL_2", linkKey: "REQUIRED_CHANNEL_2_LINK", labelAr: "📢 الانضمام للقناة الثانية", labelEn: "📢 Join Channel 2" },
    { key: "REQUIRED_GROUP_1", linkKey: "REQUIRED_GROUP_1_LINK", labelAr: "💬 الانضمام للجروب الأول", labelEn: "💬 Join Group 1" },
    { key: "REQUIRED_GROUP_2", linkKey: "REQUIRED_GROUP_2_LINK", labelAr: "💬 الانضمام للجروب الثاني", labelEn: "💬 Join Group 2" },
    { key: "MANDATORY_JOIN_CHAT_ID", linkKey: "MANDATORY_JOIN_LINK", labelAr: "📢 الانضمام للجروب الرسمي", labelEn: "📢 Join Official Group" },
  ];
  for (const d of defs) {
    let raw = String(process.env[d.key] || "").trim();
    let link = String(process.env[d.linkKey] || "").trim();
    if (!raw && !link) continue;

    let chatId = raw;
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      if (!link) link = raw;
      const match = raw.match(/t\.me\/([a-zA-Z0-9_]+)$/);
      if (match && !match[1].startsWith("+")) {
        chatId = `@${match[1]}`;
      } else {
        chatId = "";
      }
    }

    if (!link && chatId.startsWith("@")) {
      link = `https://t.me/${chatId.replace(/^@/, "")}`;
    }

    items.push({
      chatId,
      link: link || "https://t.me/",
      labelAr: d.labelAr,
      labelEn: d.labelEn,
    });
  }
  return items;
}

async function checkMandatoryJoin(api, userId) {
  const items = mandatorySubscriptionsConfig();
  if (!items.length) return { ok: true, missing: [] };
  const missing = [];
  for (const item of items) {
    if (!item.chatId) continue;
    try {
      const member = await api.getChatMember(item.chatId, userId);
      const status = String(member?.status || "").toLowerCase();
      if (!["creator", "administrator", "member"].includes(status)) {
        missing.push(item);
      }
    } catch (error) {
      log.warn("bot", `Mandatory join check failed for user ${userId} on ${item.chatId}: ${error.message}`);
      missing.push(item);
    }
  }
  if (missing.length) return { ok: false, missing };
  return { ok: true, missing: [] };
}

async function sendMandatoryJoinPrompt(api, store, chatId, userId, messageId = null) {
  const check = await checkMandatoryJoin(api, userId);
  if (check.ok) return true;
  const lang = store ? store.getUserLanguage(userId) : "ar";
  const text = panel(t("mandatory_join_title", lang), [
    t("mandatory_join_body", lang),
  ]);
  const rows = check.missing.map((item) => [{
    text: lang === "en" ? item.labelEn : item.labelAr,
    url: item.link,
  }]);
  rows.push([{ text: t("btn_check_join", lang), callback_data: "check_join" }]);
  await safeEditOrSend(api, chatId, messageId, text, { reply_markup: { inline_keyboard: rows } });
  return false;
}

function replyMenuKeyboard(isStaff = false, lang = "ar") {
  const isAr = lang === "ar";
  const keyboard = [
    [
      { text: isAr ? "🏠 الرئيسية" : "🏠 Home" },
      { text: isAr ? "🛍️ المنتجات" : "🛍️ Products" },
    ],
  ];
  if (isStaff) {
    keyboard.push([{ text: t("btn_admin_panel", lang) }]);
  }
  return { keyboard, resize_keyboard: true };
}

function homeKeyboard(isStaff = false, lang = "ar") {
  const isAr = lang === "ar";
  return {
    inline_keyboard: [
      [
        { text: isAr ? "🛒 تصفح المنتجات" : "🛒 Browse Products", callback_data: "main:shop" },
        { text: isAr ? "💼 المحفظة" : "💼 Wallet", callback_data: "main:wallet" },
      ],
      [
        { text: isAr ? "📖 شرح البوت" : "📖 Bot Guide", callback_data: "main:guide" },
        { text: isAr ? "➕ المزيد" : "➕ More", callback_data: "main:more" },
      ],
      [
        { text: isAr ? "🌐 اللغة" : "🌐 Language", callback_data: "main:language" },
        adminContactButton(isAr ? "💬 الدعم الفني" : "💬 Support"),
      ],
      ...(isStaff ? [[{ text: isAr ? "⚙️ لوحة الإدارة والتحكم" : "⚙️ Admin Terminal", callback_data: "main:admin" }]] : []),
    ],
  };
}

function subNavKeyboard(lang = "ar", extraRows = []) {
  const isAr = lang === "ar";
  return {
    inline_keyboard: [
      ...extraRows,
      [
        { text: isAr ? "⚡ شحن الرصيد" : "⚡ Top-up", callback_data: "main:topup" },
        { text: isAr ? "🏠 القائمة الرئيسية" : "🏠 Main Menu", callback_data: "main:home" },
      ],
    ],
  };
}

async function showLanguageMenu(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const text = panel(t("btn_language", lang), [t("select_language_prompt", lang)]);
  const keyboard = {
    inline_keyboard: [
      [
        { text: `${t("btn_lang_ar", lang)}${lang === "ar" ? " ✅" : ""}`, callback_data: "lang:ar" },
        { text: `${t("btn_lang_en", lang)}${lang === "en" ? " ✅" : ""}`, callback_data: "lang:en" },
      ],
      [{ text: t("btn_home", lang), callback_data: "main:home" }],
    ],
  };
  await safeEditOrSend(api, chatId, messageId, text, { reply_markup: keyboard });
}

function adminKeyboard(isSuperAdmin = false, isMaintenance = false) {
  const rows = [
    [{ text: "➕ إضافة منتج جديد", callback_data: "merchant:create_product" }, { text: "📦 منتجاتي والمخزون", callback_data: "merchant:products" }],
    [{ text: "⏳ الطلبات المعلقة", callback_data: "merchant:orders" }, { text: "📊 تقارير الأرباح", callback_data: "merchant:reports" }],
  ];
  if (isSuperAdmin) {
    rows.push([
      { text: "👥 سجل العملاء والأرصدة", callback_data: "admin:customers:0" },
      { text: "📦 سجل جميع الطلبات", callback_data: "admin:orders:all:0" }
    ]);
    rows.push([
      { text: "🔍 بحث برقم الأوردر", callback_data: "admin:search_order" },
      { text: "🔍 بحث عن عميل", callback_data: "admin:search_customer" }
    ]);
    rows.push([
      { text: "💵 إضافة رصيد", callback_data: "admin:credit" },
      { text: "🔄 تصفير رصيد", callback_data: "admin:zero" }
    ]);
    rows.push([
      { text: "🏷️ تحديد سعر خاص لزبون", callback_data: "admin:custom_price" },
      { text: "🌐 تقرير المنصة الشامل", callback_data: "admin:report" }
    ]);
    rows.push([
      { text: "👤 إضافة تاجر", callback_data: "admin:add_merchant" },
      { text: "🛡️ إضافة أدمن", callback_data: "admin:add_admin" }
    ]);
    rows.push([
      { text: "👥 جميع التجار", callback_data: "admin:merchants" },
      { text: "🛡️ جميع الأدمنز", callback_data: "admin:admins" }
    ]);
    rows.push([
      { text: "➖ إزالة تاجر", callback_data: "admin:remove_merchant" },
      { text: "⛔ إزالة أدمن", callback_data: "admin:remove_admin" }
    ]);
    rows.push([
      { text: "📢 إرسال رسالة جماعية", callback_data: "admin:broadcast" },
      { text: "📱 سجل رسائل التحويل SMS", callback_data: "admin:sms_transfers" }
    ]);
    rows.push([
      { text: isMaintenance ? "▶️ إيقاف وضع الصيانة (تفعيل البوت)" : "🛠️ تفعيل وضع الصيانة (إيقاف البوت)", callback_data: "admin:toggle_maintenance" }
    ]);
  }
  rows.push([{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }]);
  return { inline_keyboard: rows };
}

function productTypeKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "⚡ تسليم فوري (Ready Stock)", callback_data: "merchant:wizard_type:ready_stock" }],
      [{ text: "🛠️ تسليم بمساعدة البائع (Assisted)", callback_data: "merchant:wizard_type:assisted" }],
      [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
    ]
  };
}

function renderCyberStockBar(count) {
  if (count <= 0) return "🔴 [░░░░░░░░░░] 0% (نفد المخزون)";
  const maxVisual = 20;
  const filled = Math.min(10, Math.max(1, Math.round((Math.min(count, maxVisual) / maxVisual) * 10)));
  const empty = 10 - filled;
  const pct = Math.min(100, Math.round((count / maxVisual) * 100));
  const color = count > 5 ? "🟢" : "🟠";
  return `${color} [${"█".repeat(filled)}${"░".repeat(empty)}] ${pct}% (${count} متاح)`;
}

function productListKeyboard(products) {
  const rows = products.map((product) => {
    let stockBadge = "";
    if (product.fulfillment_type === "ready_stock") {
      const count = product.available_stock || 0;
      if (count > 5) stockBadge = ` • 🟢 [${count}]`;
      else if (count > 0) stockBadge = ` • 🟠 [${count}]`;
      else stockBadge = ` • 🔴 [نفد]`;
    } else {
      stockBadge = ` • 🛠️ [خدمة]`;
    }
    return [{ text: `🎮 ${product.title} ╏ ${formatMoney(product.price_piasters)}${stockBadge}`, callback_data: `product:${product.id}` }];
  });
  rows.push([
    { text: "⚡ شحن رصيد", callback_data: "main:topup" },
    { text: "🏠 القائمة الرئيسية", callback_data: "main:home" },
  ]);
  return { inline_keyboard: rows };
}

function productActions(product, isAvailable = true, effectivePricePiasters = null) {
  const rows = [];
  const btnPrice = effectivePricePiasters != null ? effectivePricePiasters : product.price_piasters;
  if (isAvailable) {
    rows.push([{ text: `🛒 شراء الآن ╏ ${formatMoney(btnPrice)}`, callback_data: `buy:${product.id}` }]);
  }
  rows.push([
    { text: "👈 عودة للمتجر", callback_data: "main:shop" },
    { text: "🏠 القائمة الرئيسية", callback_data: "main:home" },
  ]);
  return { inline_keyboard: rows };
}

function checkoutKeyboard(product, quantity, unitPrice, userBalance) {
  const totalPiasters = unitPrice * quantity;
  const maxQty = product.fulfillment_type === "ready_stock" ? (product.available_stock || 1) : 99;
  const rows = [];

  // أزرار التحكم بالكمية إذا كان هناك إمكانية لاختيار أكثر من قطعة
  if (maxQty > 1) {
    const counterRow = [];
    if (quantity > 1) {
      counterRow.push({ text: "➖ تقليل", callback_data: `buy_qty:${product.id}:${quantity - 1}` });
    } else {
      counterRow.push({ text: "⛔", callback_data: "noop" });
    }
    counterRow.push({ text: `🔢 الكمية: ${quantity}`, callback_data: "noop" });
    if (quantity < maxQty) {
      counterRow.push({ text: "➕ زيادة", callback_data: `buy_qty:${product.id}:${quantity + 1}` });
    } else {
      counterRow.push({ text: "⛔ الحد الأقصى", callback_data: "noop" });
    }
    rows.push(counterRow);

    const quickRow = [];
    [1, 2, 3, 5, 10].forEach((q) => {
      if (q <= maxQty && q !== quantity) {
        quickRow.push({ text: `${q}`, callback_data: `buy_qty:${product.id}:${q}` });
      }
    });
    quickRow.push({ text: "✍️ كمية أخرى", callback_data: `buy_custom:${product.id}` });
    rows.push(quickRow);
  }

  // خيار 1: الشراء من رصيد المحفظة
  if (userBalance >= totalPiasters) {
    rows.push([{ text: `💼 الشراء من رصيد المحفظة ╏ ${formatMoney(totalPiasters)}`, callback_data: `pay_wallet:${product.id}:${quantity}` }]);
  } else {
    rows.push([{ text: `💼 الشراء من المحفظة (ينقصك ${formatMoney(totalPiasters - userBalance)})`, callback_data: `pay_wallet_insufficient:${product.id}:${quantity}` }]);
  }

  // خيار 2: تحويل قيمة المنتج مباشرة
  rows.push([{ text: `💸 تحويل قيمة المنتج مباشرة ╏ ${formatMoney(totalPiasters)}`, callback_data: `pay_direct:${product.id}:${quantity}` }]);

  // خيارات التنقل
  rows.push([
    { text: "👈 عودة للمنتج", callback_data: `product:${product.id}` },
    { text: "🏠 الرئيسية", callback_data: "main:home" },
  ]);

  return { inline_keyboard: rows };
}

async function showCheckoutMenu(api, store, chatId, userId, product, quantity = 1, messageId = null) {
  if (!product || product.status !== "active") {
    await safeEditOrSend(api, chatId, messageId, "⚠️ هذا المنتج غير متاح حالياً.", { reply_markup: homeKeyboard(false) });
    return;
  }
  const isReady = product.fulfillment_type === "ready_stock";
  const availableStock = product.available_stock || 0;
  if (isReady && availableStock <= 0) {
    await safeEditOrSend(api, chatId, messageId, panel("🔴 نفد المخزون", ["عذراً، هذا المنتج غير متوفر في المخزون حالياً."]), { reply_markup: homeKeyboard(false) });
    return;
  }

  const maxQty = isReady ? availableStock : 99;
  const safeQty = Math.max(1, Math.min(maxQty, Number(quantity) || 1));
  const unitPrice = store.effectivePrice(userId, product);
  const totalPiasters = unitPrice * safeQty;
  const userBalance = store.balance(userId);

  const lines = [
    `📦 **المنتج:** ${product.title}`,
    `💵 **سعر القطعة:** ${formatMoney(unitPrice)}`,
    `🔢 **الكمية المحددة:** **${safeQty}** قطعة`,
    `💰 **الإجمالي المطلوب:** **${formatMoney(totalPiasters)}**`,
    `💼 **رصيدك الحالي:** ${formatMoney(userBalance)}`,
  ];

  if (isReady) {
    lines.push(`📦 **المخزون المتاح:** ${availableStock} قطعة`);
  } else {
    lines.push(`🛠️ **نوع التسليم:** تنفيذ خدمة بمساعدة`);
  }
  lines.push("");
  lines.push("👇 يمكنك تعديل الكمية بالأزرار أو اختيار وسيلة الدفع المناسبة:");

  const keyboard = checkoutKeyboard(product, safeQty, unitPrice, userBalance);
  await safeEditOrSend(api, chatId, messageId, panel("🛍️ تحديد الكمية وطريقة الدفع", lines), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function showDirectPaymentMenu(api, store, chatId, userId, product, quantity, messageId = null) {
  const unitPrice = store.effectivePrice(userId, product);
  const totalPiasters = unitPrice * quantity;
  const lines = [
    `📦 **المنتج:** ${product.title}`,
    `🔢 **الكمية:** **${quantity}** قطعة`,
    `💰 **المبلغ المطلوب تحويله:** **${formatMoney(totalPiasters)}**`,
    "",
    "اختر وسيلة التحويل المباشر المناسبة لك لتسليم طلبك فوراً:",
  ];

  const rows = [];
  if (isAutoTopupEnabled()) {
    rows.push([{ text: "📱 محفظة كاش (فودافون/اتصالات/أورنج/وي)", callback_data: `direct_pay:wallet:${product.id}:${quantity}` }]);
    rows.push([{ text: "⚡ إنستاباي InstaPay (تحويل فوري)", callback_data: `direct_pay:instapay:${product.id}:${quantity}` }]);
    rows.push([{ text: "🪙 باينانس Binance Pay (تحويل UID)", callback_data: `direct_pay:binance:${product.id}:${quantity}` }]);
  }
  rows.push([{ text: "🔙 عودة لتفاصيل الطلب", callback_data: `buy_qty:${product.id}:${quantity}` }]);

  await safeEditOrSend(api, chatId, messageId, panel("💸 تحويل قيمة المنتج مباشرة", lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

function merchantProductKeyboard(product, isDiscountActive = false) {
  const rows = [];
  if (product.fulfillment_type === "ready_stock") {
    rows.push([{ text: "➕ إضافة مخزون", callback_data: `merchant:add_stock:${product.id}` }]);
    rows.push([{ text: `👁️ عرض وحذف المخزون (${product.available_stock || 0})`, callback_data: `merchant:view_stock:${product.id}:0` }]);
    rows.push([{ text: "🗑️ مسح كل المخزون المتاح", callback_data: `merchant:clear_stock_confirm:${product.id}` }]);
  }
  rows.push([
    { text: "✏️ تعديل الاسم", callback_data: `merchant:edit_title:${product.id}` },
    { text: "✏️ تعديل السعر", callback_data: `merchant:edit_price:${product.id}` },
  ]);
  rows.push([
    { text: "✏️ تعديل الوصف", callback_data: `merchant:edit_desc:${product.id}` },
    { text: "🏷️ تعديل التصنيف", callback_data: `merchant:edit_category:${product.id}` },
  ]);
  if (isDiscountActive) {
    rows.push([
      { text: "🔥 تعديل الخصم المؤقت", callback_data: `merchant:set_discount:${product.id}` },
      { text: "❌ إلغاء الخصم", callback_data: `merchant:clear_discount:${product.id}` },
    ]);
  } else {
    rows.push([{ text: "🔥 عمل خصم مؤقت لمدة محددة", callback_data: `merchant:set_discount:${product.id}` }]);
  }
  rows.push([{ text: product.status === "active" ? "⏸️ إيقاف المنتج" : "▶️ تفعيل المنتج", callback_data: `merchant:toggle:${product.id}` }]);
  rows.push([{ text: "🗑️ حذف / أرشفة المنتج", callback_data: `merchant:delete:${product.id}` }]);
  rows.push([{ text: "👈 عودة لمنتجاتي", callback_data: "merchant:products" }]);
  return { inline_keyboard: rows };
}

function topupKeyboard() {
  const methods = manualPaymentMethods();
  return {
    inline_keyboard: [
      ...methods.map((method) => [{ text: `💳 الدفع عبر ${method.label}`, callback_data: `manual_topup:${method.method}` }]),
      [adminContactButton("📞 التواصل مع الأدمن للشحن المباشر")],
      [{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }],
    ]
  };
}

function homeText(store, userId, from = {}) {
  const lang = store.getUserLanguage(userId);
  const user = store.getUser(userId) || from;
  const name = displayName(user);
  const balance = formatMoney(store.balance(userId));
  const brand = brandName().toUpperCase();

  if (lang === "en") {
    return [
      `╔══════════════════════════════╗`,
      `      ⚡ AI STUDIO STORE ⚡`,
      `   Digital Subscriptions Store`,
      `╚══════════════════════════════╝`,
      "",
      `◈ Customer ╏ **${escMd(name)}**`,
      `◈ User ID  ╏ \`${userId}\``,
      `◈ Balance  ╏ **${balance}** ⚡`,
      `◈ Status   ╏ 🟢 [ACTIVE & READY]`,
      "",
      `╭─[ ⚡ INSTANT DIGITAL TOP-UP ]────────`,
      `│ E-Wallets • InstaPay • Binance Pay`,
      `╰─────────────────────────────────`,
      "",
      `🤖 AI tools, digital subscriptions & accounts with instant delivery.`,
      `👇 Select an option from the menu below:`,
    ].join("\n");
  }

  return [
    `╔══════════════════════════════╗`,
    `      ⚡ AI STUDIO STORE ⚡`,
    `  متجر الاشتراكات والخدمات الرقمية`,
    `╚══════════════════════════════╝`,
    "",
    `◈ المـسـتـخـدم ╏ **${escMd(name)}**`,
    `◈ مـعـرّف الـحـسـاب ╏ \`${userId}\``,
    `◈ رصـيـد الـمـحـفـظـة ╏ **${balance}** ⚡`,
    `◈ حـالـة الـحـسـاب ╏ 🟢 [مـفـعـل وجـاهـز لـلـشـراء]`,
    "",
    `╭─[ ⚡ شـحـن فـوري وتـلـقـائـي ]───────`,
    `│ فودافون كاش • إنستاباي • Binance Pay`,
    `╰─────────────────────────────────`,
    "",
    `🤖 اشتراكات رقمية، حسابات، وأدوات تقنية ذكية بتسليم فوري.`,
    `👇 اختر وجهتك من القائمة أدناه:`,
  ].join("\n");
}

function productText(store, userId, product) {
  const price = store.effectivePrice(userId, product);
  const origPrice = Number(product.price_piasters || 0);
  const hasTimedDiscount = store.isDiscountActive(product) && price < origPrice;
  const weeklySold = typeof store.getWeeklySoldCount === "function" ? store.getWeeklySoldCount(product.id) : 0;

  const lines = [
    `📦 **${escMd(product.title)}**`,
    "",
  ];

  if (hasTimedDiscount) {
    lines.push(`💰 السعر: **${formatMoney(price)}** للقطعة (بدلاً من ${formatMoney(origPrice)})`);
    lines.push(`🔥 **خصم مؤقت** حتى: ${formatDateTime(product.discount_ends_at)}`);
  } else {
    lines.push(`💰 السعر: **${formatMoney(price)}** للقطعة`);
  }

  if (product.fulfillment_type === "ready_stock") {
    const count = product.available_stock || 0;
    lines.push(`📦 المتوفر: **${count}**`);
  } else {
    lines.push(`📦 المتوفر: **حسب الطلب**`);
  }

  if (weeklySold > 0) {
    lines.push(`🔥 اتباع منه **${weeklySold}** الأسبوع ده`);
  }

  lines.push(`🏷️ القسم: ${escMd(product.category || "عام")}`);
  lines.push("");

  if (product.description) {
    lines.push(`📝 **المميزات والتفاصيل:**`);
    lines.push("");
    lines.push(escMd(product.description));
    lines.push("");
  }

  if (product.fulfillment_type === "ready_stock") {
    lines.push(`🚀 التسليم تلقائي فوري بعد تأكيد الدفع`);
  } else {
    lines.push(`🛠️ تسليم يدوي سريع بعد تأكيد الدفع`);
  }

  return lines.join("\n");
}

async function showGuide(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const lines = isAr
    ? [
        "🛒 **طريقة الشراء من البوت:**",
        "1. اضغط على «تصفح المنتجات» واختر المنتج المناسب لك.",
        "2. راجع السعر والمميزات والمخزون المتاح ثم اضغط «شراء الآن».",
        "3. حدّد الكمية وادفع من رصيد محفظتك أو بالتحويل المباشر.",
        "4. المنتجات الفورية تُسلَّم تلقائياً بعد تأكيد الدفع مباشرة.",
        "",
        "💳 **طريقة شحن الرصيد:**",
        "1. اضغط على «المحفظة» ثم «شحن الرصيد».",
        "2. **المحفظة الإلكترونية:** حوّل المبلغ من أي محفظة إلى الرقم الظاهر، ثم أرسل **رقم الموبايل المحوَّل منه فقط**.",
        "3. **إنستاباي (InstaPay):** حوّل المبلغ إلى رقم المحفظة الظاهر، ثم أرسل **الاسم الثنائي** لحسابك في إنستاباي.",
        "4. يتم التحقق من التحويل وإضافة الرصيد تلقائياً فوراً.",
        "",
        "📖 **دليل الاختصارات:**",
        "• M = شهر · Y = سنة",
        "• FW = ضمان كامل المدة",
        "• 3W = ضمان 3 أيام",
        "• NW = بدون ضمان",
      ]
    : [
        "🛒 **How to buy:**",
        "1. Tap «Browse Products» and select a product.",
        "2. Review price, details, and stock, then tap «Buy Now».",
        "3. Choose quantity and pay with wallet balance or direct transfer.",
        "4. Ready-stock items are delivered automatically once confirmed.",
        "",
        "💳 **How to top up:**",
        "1. Go to «Wallet» then «Top-up».",
        "2. **E-Wallet:** Transfer to the shown wallet number and send your **sender mobile number only**.",
        "3. **InstaPay:** Transfer to the shown wallet number and send your **full two-word InstaPay name**.",
        "4. Transfers are verified and credited automatically.",
        "",
        "📖 **Shortcuts Guide:**",
        "• M = Month · Y = Year",
        "• FW = Full-duration warranty",
        "• 3W = 3-day warranty",
        "• NW = No warranty",
      ];

  const keyboard = {
    inline_keyboard: [
      [
        { text: isAr ? "🛒 تصفح المنتجات" : "🛒 Browse Products", callback_data: "main:shop" },
        { text: isAr ? "⚡ شحن الرصيد" : "⚡ Top-up", callback_data: "main:topup" },
      ],
      [{ text: isAr ? "🏠 القائمة الرئيسية" : "🏠 Main Menu", callback_data: "main:home" }],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, panel(isAr ? "📖 شرح البوت ودليل الاستخدام" : "📖 Bot Guide", lines), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function safeEditOrSend(api, chatId, messageId, text, options = {}) {
  if (messageId) {
    try {
      return await api.editMessageText(chatId, messageId, text, options);
    } catch {
      try {
        return await api.editMessageCaption(chatId, messageId, text, options);
      } catch { }
    }
  }
  return api.sendMessage(chatId, text, options);
}

async function showHome(api, store, superAdmins, chatId, from, messageId = null) {
  const id = store.ensureUser(from);
  const stf = staffStatus(store, superAdmins, id);
  const lang = store.getUserLanguage(id);
  const inlineKbd = homeKeyboard(stf.isSuperAdmin || stf.isMerchant, lang);
  const caption = homeText(store, id, from);

  if (messageId) {
    return safeEditOrSend(api, chatId, messageId, caption, {
      parse_mode: "Markdown",
      reply_markup: inlineKbd,
    });
  }

  // Anchor persistent reply menu at bottom
  await api.sendMessage(chatId, "⚡", {
    reply_markup: replyMenuKeyboard(stf.isSuperAdmin || stf.isMerchant, lang),
  }).catch(() => { });

  // Send visual Cyber Store Banner Photo if present on disk
  if (fs.existsSync(BANNER_PATH)) {
    try {
      return await api.sendPhoto(chatId, BANNER_PATH, {
        caption,
        parse_mode: "Markdown",
        reply_markup: inlineKbd,
      });
    } catch (err) {
      console.warn("[showHome] sendPhoto failed, fallback to text:", err.message);
    }
  }

  return api.sendMessage(chatId, caption, {
    parse_mode: "Markdown",
    reply_markup: inlineKbd,
  });
}

async function showShop(api, store, chatId, messageId = null) {
  const allProducts = store.listProducts({ status: "active" });
  const products = allProducts.slice(0, 30);
  const lines = [
    `╔══════════════════════════════╗`,
    `  🛒 مـتـجـر الـكـروت والـمـنـتـجـات  ⚡`,
    `╚══════════════════════════════╝`,
    "",
    products.length
      ? `🎮 يتوفر حالياً: **${allProducts.length}** منتج جاهز للشراء الفوري.\nاختر المنتج لمشاهدة شريط المخزون وتأكيد الطلب:`
      : `⚠️ لا توجد منتجات معروضة حالياً في المتجر.`,
  ];
  if (allProducts.length > 30) lines.push(`(يتم عرض أول 30 منتج من إجمالي ${allProducts.length})`);
  const text = lines.join("\n");
  await safeEditOrSend(api, chatId, messageId, text, { parse_mode: "Markdown", reply_markup: productListKeyboard(products) });
}

async function showWallet(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const balance = store.balance(userId);
  const lines = [
    `╔══════════════════════════════╗`,
    `  💼 مـحـفـظـة AI Studio الـرقـمـيـة`,
    `╚══════════════════════════════╝`,
    "",
    `◈ رصـيـدك الـحـالـي ╏ **${formatMoney(balance)}** ⚡`,
    `◈ حـالـة الـمـحـفـظـة ╏ 🟢 [مـفـعـلـة وجـاهـزة لـلـشـراء]`,
    "",
    isAr
      ? "💡 يمكنك شحن رصيدك عبر المحافظ أو إنستاباي أو باينانس، أو الاطلاع على كشف الحساب بالتفصيل:"
      : "💡 You can add balance via E-Wallet, InstaPay, or Binance Pay, or view your balance statement:",
  ];

  const keyboard = {
    inline_keyboard: [
      [{ text: isAr ? "⚡ إضافة رصيد (شحن)" : "⚡ Add Balance", callback_data: "main:topup" }],
      [{ text: isAr ? "📜 كشف حساب الرصيد" : "📜 Balance Statement", callback_data: "main:statement" }],
      [{ text: isAr ? "🏠 القائمة الرئيسية" : "🏠 Main Menu", callback_data: "main:home" }],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, lines.join("\n"), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

const showBalance = showWallet;

async function showMoreMenu(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const lines = [
    `╔══════════════════════════════╗`,
    `     ➕ الـخـدمـات والـمـزيـد`,
    `╚══════════════════════════════╝`,
    "",
    isAr ? "👇 اختر من القائمة التالية للوصول للخدمات الإضافية:" : "👇 Select a service from the options below:",
  ];

  const keyboard = {
    inline_keyboard: [
      [
        { text: isAr ? "👤 الملف الشخصي" : "👤 Profile", callback_data: "main:account" },
        adminContactButton(isAr ? "💬 الدعم الفني" : "💬 Support"),
      ],
      [
        { text: isAr ? "📋 سجل المشتريات" : "📋 Purchase History", callback_data: "main:orders" },
        { text: isAr ? "📜 كشف الحساب" : "📜 Statement", callback_data: "main:statement" },
      ],
      [
        { text: isAr ? "🔍 البحث عن اشتراك" : "🔍 Search", callback_data: "main:search" },
      ],
      [
        { text: isAr ? "🏠 القائمة الرئيسية" : "🏠 Main Menu", callback_data: "main:home" },
      ],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, lines.join("\n"), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function showStatement(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const deposits = store.userDepositLedger(userId, 15);
  const balance = store.balance(userId);

  const lines = [
    `╔══════════════════════════════╗`,
    `  📜 كـشـف حـسـاب الـرصـيـد والـشـحـن`,
    `╚══════════════════════════════╝`,
    "",
    `◈ رصـيـدك الـحـالـي ╏ **${formatMoney(balance)}** ⚡`,
    "",
    isAr ? "╭─[ 💰 سـجـل كـل رصـيـد أُضـيـف لـحـسـابـك ]───────" : "╭─[ 💰 DEPOSIT HISTORY ]───────────",
  ];

  if (deposits.length) {
    for (const d of deposits) {
      const dateStr = formatDateTime(d.created_at);
      const noteStr = escMd(d.note || "شحن رصيد");
      lines.push(`│ ➕ **${formatMoney(d.amount_piasters)}**`);
      lines.push(`│   📅 التاريخ: ${dateStr}`);
      lines.push(`│   📝 التفاصيل: ${noteStr}`);
      lines.push("├─────────────────────────────────");
    }
    lines[lines.length - 1] = "╰─────────────────────────────────";
  } else {
    lines.push(isAr ? "│ 💡 لا توجد عمليات شحن رصيد مسجلة حتى الآن." : "│ 💡 No deposit records found yet.");
    lines.push("╰─────────────────────────────────");
  }

  const keyboard = {
    inline_keyboard: [
      [{ text: isAr ? "⚡ إضافة رصيد" : "⚡ Add Balance", callback_data: "main:topup" }],
      [{ text: isAr ? "💼 المحفظة" : "💼 Wallet", callback_data: "main:wallet" }, { text: isAr ? "➕ المزيد" : "➕ More", callback_data: "main:more" }],
      [{ text: isAr ? "🏠 الرئيسية" : "🏠 Home", callback_data: "main:home" }],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, lines.join("\n"), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function showOrders(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const orders = store.listUserPurchaseHistory(userId, 15);
  const lines = [
    `╔══════════════════════════════╗`,
    `  📋 سـجـل الـطـلـبـات والـمـشـتـريـات`,
    `╚══════════════════════════════╝`,
    "",
  ];

  if (orders.length) {
    for (const order of orders) {
      const statusBadge = order.status === "completed" ? "🟢 مكتمل" : order.status === "awaiting_delivery" ? "⏳ قيد التنفيذ" : `⚪ ${order.status}`;
      const dateStr = formatDateTime(order.created_at);
      lines.push(`◈ **طلب #${order.id}** ╏ ${escMd(order.product_title || "اشتراك رقمي")}`);
      lines.push(`   💵 القيمة: **${formatMoney(order.total_piasters)}**`);
      lines.push(`   📅 التاريخ: ${dateStr}`);
      lines.push(`   📊 الحالة: ${statusBadge}`);
      lines.push("───────────────────────────────");
    }
  } else {
    lines.push(isAr ? "💡 لا توجد لديك طلبات أو مشتريات سابقة حتى الآن." : "💡 You have no purchase history yet.");
  }

  const keyboard = {
    inline_keyboard: [
      [{ text: isAr ? "🛒 تصفح المنتجات" : "🛒 Browse Products", callback_data: "main:shop" }],
      [{ text: isAr ? "➕ المزيد" : "➕ More", callback_data: "main:more" }, { text: isAr ? "🏠 الرئيسية" : "🏠 Home", callback_data: "main:home" }],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, lines.join("\n"), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function showAccount(api, store, chatId, userId, from = {}, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const user = store.getUser(userId) || from;
  const balance = store.balance(userId);
  const ordersCount = store.listUserPurchaseHistory(userId, 100).length;
  const joinDate = user.created_at ? formatDateTime(user.created_at) : "غير محدد";

  const lines = [
    `╔══════════════════════════════╗`,
    `  👤 مـلـف الـعـمـيـل الـشـخـصـي`,
    `╚══════════════════════════════╝`,
    "",
    `◈ الاسـم ╏ **${escMd(displayName(user))}**`,
    `◈ المـعـرّف (ID) ╏ \`${userId}\``,
    `◈ رصـيـد الـمـحـفـظـة ╏ **${escMd(formatMoney(balance))}** ⚡`,
    `◈ إجـمـالـي الـمـشـتـريـات ╏ **${ordersCount}** طلب`,
    `◈ تـاريـخ الانـضـمـام ╏ ${joinDate}`,
    `◈ الـعـضـويـة ╏ 🎖️ [VIP Customer]`,
  ];

  const keyboard = {
    inline_keyboard: [
      [{ text: isAr ? "⚡ إضافة رصيد" : "⚡ Add Balance", callback_data: "main:topup" }],
      [{ text: isAr ? "📋 مشترياتي" : "📋 My Orders", callback_data: "main:orders" }, { text: isAr ? "📜 كشف الحساب" : "📜 Statement", callback_data: "main:statement" }],
      [{ text: isAr ? "➕ المزيد" : "➕ More", callback_data: "main:more" }, { text: isAr ? "🏠 الرئيسية" : "🏠 Home", callback_data: "main:home" }],
    ],
  };

  await safeEditOrSend(api, chatId, messageId, lines.join("\n"), {
    parse_mode: "Markdown",
    reply_markup: keyboard,
  });
}

async function showContactAdmin(api, store, chatId, messageId = null) {
  const url = adminContactUrl() || "https://t.me/m_salm1";
  const lines = [
    "💬 خدمة العملاء والدعم الفني المباشر",
    "",
    "يمكنك التواصل مباشرة مع الأدمن لحل أي استفسار أو مشكلة:",
    "👤 حساب الدعم: @m_salm1",
    "",
    "👇 اضغط على الزر أدناه لبدء المحادثة فوراً:"
  ];
  const keyboard = {
    inline_keyboard: [
      [{ text: "💬 فتح محادثة الأدمن مباشرة (@m_salm1)", url }],
      [{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }],
    ],
  };
  await safeEditOrSend(api, chatId, messageId, panel("📞 التواصل مع الأدمن", lines), { reply_markup: keyboard });
}

async function showTopupMenu(api, store, chatId, userId, messageId = null) {
  const lang = store.getUserLanguage(userId);
  const isAr = lang === "ar";
  const text = panel(isAr ? "⚡ شحن رصيد المحفظة" : "⚡ Top-up Wallet", [
    isAr ? "اختر وسيلة الشحن المناسبة لك لتأكيد الرصيد تلقائياً:" : "Choose your preferred payment method:",
  ]);

  const rows = [];
  if (isAutoTopupEnabled()) {
    rows.push([
      { text: isAr ? "📱 محفظة كاش (تأكيد بالرقم)" : "📱 E-Wallet (Confirm by Phone)", callback_data: "auto_topup:wallet" }
    ]);
    rows.push([
      { text: isAr ? "⚡ إنستاباي InstaPay (تحويل للمحفظة - تأكيد بالاسم)" : "⚡ InstaPay (Confirm by Name)", callback_data: "auto_topup:instapay" }
    ]);
    rows.push([
      { text: isAr ? "🪙 باينانس Binance Pay (تحويل UID)" : "🪙 Binance Pay (Transfer UID)", callback_data: "auto_topup:binance" }
    ]);
  }

  if (topupsEnabled()) {
    rows.push([{ text: isAr ? "💳 شحن يدوي بمراجعة الإيصال" : "💳 Manual Top-up", callback_data: "topup_select:wallet" }]);
  }

  rows.push([adminContactButton(t("btn_contact_admin_topup", lang))]);
  rows.push([{ text: isAr ? "💼 المحفظة" : "💼 Wallet", callback_data: "main:wallet" }, { text: t("btn_home", lang), callback_data: "main:home" }]);

  await safeEditOrSend(api, chatId, messageId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows }
  });
}

async function showAdmin(api, store, superAdmins, chatId, userId, messageId = null) {
  const stf = staffStatus(store, superAdmins, userId);
  if (!stf.isSuperAdmin && !stf.isMerchant) {
    await safeEditOrSend(api, chatId, messageId, panel("🚫 وصول غير مصرح", ["هذه المنطقة مخصصة للإدارة والطاقم فقط."]), { reply_markup: homeKeyboard(false) });
    return;
  }
  const isMaint = store.getMaintenanceMode();
  let lines = [];
  if (stf.isSuperAdmin) {
    const pStats = store.platformStats();
    lines = [
      `👥 **الأعضاء:** ${pStats.users} عضو  |  👤 **التجار:** ${pStats.merchants}`,
      `📦 **المنتجات:** ${pStats.products}  |  🛍️ **الطلبات:** ${pStats.orders}`,
      `⏳ **طلبات قيد التسليم:** ${pStats.pending}  |  ✅ **مكتملة:** ${pStats.completed || 0}`,
      `💵 **إجمالي المبيعات:** ${formatMoney(pStats.gross)}`,
      `💰 **أرصدة محافظ العملاء:** ${formatMoney(pStats.totalUserBalances)}`,
      `📥 **إجمالي المبالغ المشحونة:** ${formatMoney(pStats.totalRecharged)}`,
      "",
      isMaint ? "⚠️ وضع الصيانة مفعل (البوت متوقف للمستخدمين)" : "🟢 البوت يعمل حالياً لجميع المستخدمين",
    ];
  } else {
    const stats = store.merchantStats(userId);
    lines = [
      `📦 عدد منتجاتك: ${stats.product_count || 0}`,
      `🛍️ إجمالي الطلبات: ${stats.order_count || 0}`,
      `⏳ طلبات قيد التسليم: ${stats.pending_delivery || 0}`,
      `💵 إجمالي الإيرادات: ${formatMoney(stats.gross_piasters || 0)}`,
      "",
      isMaint ? "⚠️ وضع الصيانة مفعل" : "🟢 البوت يعمل حالياً",
    ];
  }
  await safeEditOrSend(api, chatId, messageId, panel("⚙️ لوحة الإدارة والتحكم الشاملة", lines), {
    parse_mode: "Markdown",
    reply_markup: adminKeyboard(stf.isSuperAdmin, isMaint),
  });
}

async function showAdminCustomers(api, store, chatId, messageId = null, page = 0, search = "") {
  const pageSize = 8;
  const offset = page * pageSize;
  const { total, customers } = store.listCustomers({ limit: pageSize, offset, search });
  const totalPages = Math.ceil(total / pageSize) || 1;

  const lines = [
    `📊 إجمالي العملاء: ${total} عميل ${search ? `(نتائج البحث عن: "${search}")` : ""}`,
    `📄 الصفحة: ${page + 1} من ${totalPages}`,
    "",
  ];

  if (!customers.length) {
    lines.push(search ? "⚠️ لم يتم العثور على أي عميل يطابق هذا البحث." : "لا يوجد عملاء مسجلون حالياً.");
  } else {
    for (const c of customers) {
      const name = displayName(c);
      lines.push(`👤 **${escMd(name)}** (ID: \`${c.telegram_id}\`)`);
      lines.push(`   💳 شحن: **${formatMoney(c.total_recharged)}** | 💰 المتبقي: **${formatMoney(c.current_balance)}**`);
      lines.push(`   🛍️ طلبات: ${c.order_count} (${formatMoney(c.total_spent)})`);
      lines.push("   ─────────────────");
    }
  }

  const rows = [];
  for (const c of customers) {
    const label = `👤 ${displayName(c).slice(0, 18)} (رصيد: ${formatMoney(c.current_balance)})`;
    rows.push([{ text: label, callback_data: `admin:customer_view:${c.telegram_id}` }]);
  }

  const nav = [];
  const searchParam = search ? `:${encodeURIComponent(search)}` : "";
  if (page > 0) nav.push({ text: "◀️ السابق", callback_data: `admin:customers:${page - 1}${searchParam}` });
  if (offset + pageSize < total) nav.push({ text: "التالي ▶️", callback_data: `admin:customers:${page + 1}${searchParam}` });
  if (nav.length) rows.push(nav);

  const searchRow = [{ text: "🔍 بحث عن عميل بالاسم/ID", callback_data: "admin:search_customer" }];
  if (search) searchRow.push({ text: "🔄 عرض كل العملاء", callback_data: "admin:customers:0" });
  rows.push(searchRow);
  rows.push([{ text: "👈 عودة للإدارة", callback_data: "main:admin" }]);

  await safeEditOrSend(api, chatId, messageId, panel("👥 سجل العملاء والأرصدة", lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

async function showAdminCustomerView(api, store, chatId, targetUserId, messageId = null) {
  const cust = store.getCustomerDetails(targetUserId);
  if (!cust) {
    await safeEditOrSend(api, chatId, messageId, "⚠️ لم يتم العثور على بيانات هذا العميل.", {
      reply_markup: { inline_keyboard: [[{ text: "🔙 عودة لسجل العملاء", callback_data: "admin:customers:0" }]] }
    });
    return;
  }

  const lines = [
    `👤 **الاسم:** ${escMd(displayName(cust))}`,
    `🆔 **معرف التليجرام ID:** \`${cust.telegram_id}\``,
    `🔗 **اليوزر:** ${cust.username ? `@${escMd(cust.username)}` : "لا يوجد"}`,
    `📅 **تاريخ الانضمام:** ${formatDateTime(cust.created_at)}`,
    `🌐 **اللغة:** ${cust.language === "en" ? "English" : "العربية"}`,
    "",
    "💰 **السجل المالي والمحفظة:**",
    `💳 **إجمالي ما قام بشحنه:** **${formatMoney(cust.total_recharged)}**`,
    `💵 **الرصيد الحالي المتبقي:** **${formatMoney(cust.balance)}**`,
    `🛒 **إجمالي المشتريات:** ${formatMoney(cust.total_spent)}`,
    `🛍️ **إجمالي الطلبات:** ${cust.order_count} طلب`,
  ];

  if (cust.recentDeposits?.length) {
    lines.push("");
    lines.push("📥 **آخر عمليات الشحن:**");
    for (const d of cust.recentDeposits) {
      lines.push(`• +${formatMoney(d.amount_piasters)} (${escMd(d.note || d.type)}) - ${formatDateTime(d.created_at)}`);
    }
  }

  if (cust.recentOrders?.length) {
    lines.push("");
    lines.push("🛍️ **آخر الطلبات:**");
    for (const o of cust.recentOrders) {
      const st = o.status === "completed" ? "🟢 مكتمل" : o.status === "awaiting_delivery" ? "⏳ معلق" : "❌ ملغي";
      lines.push(`• #${o.id} ${escMd(o.product_title)} - ${formatMoney(o.total_piasters)} [${st}]`);
    }
  }

  const rows = [
    [
      { text: "💵 شحن رصيد له", callback_data: `admin:credit_to:${cust.telegram_id}` },
      { text: "🔄 تصفير الرصيد", callback_data: `admin:zero_confirm:${cust.telegram_id}` }
    ],
    [
      { text: "🏷️ سعر خاص للعميل", callback_data: `admin:custom_price_to:${cust.telegram_id}` },
      { text: "📦 طلبات هذا العميل", callback_data: `admin:user_orders:${cust.telegram_id}:0` }
    ],
    [
      { text: "💬 إرسال رسالة مباشرة للعميل", callback_data: `admin:msg_user:${cust.telegram_id}` }
    ],
    [
      { text: "🔙 عودة لسجل العملاء", callback_data: "admin:customers:0" },
      { text: "👈 لوحة الإدارة", callback_data: "main:admin" }
    ]
  ];

  await safeEditOrSend(api, chatId, messageId, panel(`👤 ملف العميل #${cust.telegram_id}`, lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

async function showAdminCustomerOrders(api, store, chatId, targetUserId, messageId = null, page = 0) {
  const pageSize = 8;
  const user = store.getUser(targetUserId);
  const userName = user ? displayName(user) : targetUserId;
  const history = store.listUserPurchaseHistory(targetUserId, 50);
  const total = history.length;
  const totalPages = Math.ceil(total / pageSize) || 1;
  const paged = history.slice(page * pageSize, (page + 1) * pageSize);

  const lines = [
    `👤 سجل طلبات العميل: **${escMd(userName)}** (ID: \`${targetUserId}\`)`,
    `📊 إجمالي الطلبات: ${total} طلب`,
    `📄 الصفحة: ${page + 1} من ${totalPages}`,
    "",
  ];

  if (!paged.length) {
    lines.push("لا توجد طلبات سابقة لهذا العميل.");
  } else {
    for (const o of paged) {
      const st = o.status === "completed" ? "🟢 مكتمل" : o.status === "awaiting_delivery" ? "⏳ معلق" : "❌ ملغي";
      lines.push(`• **#${o.id}** ${escMd(o.product_title)} - ${formatMoney(o.total_piasters)} [${st}]`);
      lines.push(`  📅 ${formatDateTime(o.created_at)}`);
    }
  }

  const rows = [];
  for (const o of paged) {
    rows.push([{ text: `🔍 تفاصيل طلب #${o.id}`, callback_data: `admin:order_view:${o.id}` }]);
  }

  const nav = [];
  if (page > 0) nav.push({ text: "◀️ السابق", callback_data: `admin:user_orders:${targetUserId}:${page - 1}` });
  if ((page + 1) * pageSize < total) nav.push({ text: "التالي ▶️", callback_data: `admin:user_orders:${targetUserId}:${page + 1}` });
  if (nav.length) rows.push(nav);

  rows.push([
    { text: "👤 عودة لملف العميل", callback_data: `admin:customer_view:${targetUserId}` },
    { text: "🔙 سجل العملاء", callback_data: "admin:customers:0" }
  ]);

  await safeEditOrSend(api, chatId, messageId, panel(`📦 طلبات العميل #${targetUserId}`, lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

async function showAdminOrders(api, store, chatId, messageId = null, filter = "all", page = 0) {
  const pageSize = 8;
  const offset = page * pageSize;
  const { total, orders } = store.listAllOrders({ limit: pageSize, offset, status: filter });
  const totalPages = Math.ceil(total / pageSize) || 1;

  const filterNames = {
    all: "الكل",
    awaiting_delivery: "⏳ قيد الانتظار",
    completed: "🟢 المكتملة",
    cancelled: "❌ الملغاة"
  };

  const lines = [
    `📊 إجمالي الطلبات: ${total} طلب (${filterNames[filter] || filter})`,
    `📄 الصفحة: ${page + 1} من ${totalPages}`,
    "",
  ];

  if (!orders.length) {
    lines.push("لا توجد طلبات مسجلة ضمن هذا التصنيف.");
  } else {
    for (const o of orders) {
      const statusBadge = o.status === "completed" ? "🟢 مكتمل" : o.status === "awaiting_delivery" ? "⏳ قيد الانتظار" : o.status === "cancelled" ? "❌ ملغي" : o.status;
      const clientName = o.first_name || (o.username ? `@${o.username}` : o.user_id);
      lines.push(`🧾 **#${o.id}** • \`${o.order_ref}\``);
      lines.push(`   📦 ${escMd(o.product_title)} (${formatMoney(o.total_piasters)})`);
      lines.push(`   👤 ${escMd(clientName)} • ${statusBadge}`);
      lines.push(`   📅 ${formatDateTime(o.created_at)}`);
      lines.push("   ─────────────────");
    }
  }

  const rows = [];
  for (const o of orders) {
    const statusIcon = o.status === "completed" ? "🟢" : o.status === "awaiting_delivery" ? "⏳" : "❌";
    rows.push([{
      text: `${statusIcon} #${o.id} ${o.product_title.slice(0, 16)} (${formatMoney(o.total_piasters)})`,
      callback_data: `admin:order_view:${o.id}`
    }]);
  }

  rows.push([
    { text: filter === "all" ? "🔘 الكل" : "الكل", callback_data: "admin:orders:all:0" },
    { text: filter === "awaiting_delivery" ? "🔘 ⏳ معلقة" : "⏳ معلقة", callback_data: "admin:orders:awaiting_delivery:0" },
    { text: filter === "completed" ? "🔘 🟢 مكتملة" : "🟢 مكتملة", callback_data: "admin:orders:completed:0" }
  ]);

  const nav = [];
  if (page > 0) nav.push({ text: "◀️ السابق", callback_data: `admin:orders:${filter}:${page - 1}` });
  if (offset + pageSize < total) nav.push({ text: "التالي ▶️", callback_data: `admin:orders:${filter}:${page + 1}` });
  if (nav.length) rows.push(nav);

  rows.push([
    { text: "🔍 بحث برقم الأوردر أو الكود", callback_data: "admin:search_order" },
    { text: "👈 عودة للإدارة", callback_data: "main:admin" }
  ]);

  await safeEditOrSend(api, chatId, messageId, panel("📦 سجل جميع الطلبات", lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

function customerChatButton(customer, userId, label = "💬 فتح شات العميل") {
  const username = String(customer?.username || "").trim().replace(/^@/, "");
  const url = username ? `https://t.me/${username}` : `tg://user?id=${userId}`;
  return { text: label, url };
}

async function showAdminOrderView(api, store, chatId, orderId, messageId = null) {
  const order = store.searchOrder(orderId);
  if (!order) {
    await safeEditOrSend(api, chatId, messageId, "⚠️ لم يتم العثور على هذا الطلب.", {
      reply_markup: { inline_keyboard: [[{ text: "🔙 عودة لسجل الطلبات", callback_data: "admin:orders:all:0" }]] }
    });
    return;
  }

  const clientName = order.customer ? displayName(order.customer) : order.user_id;
  const statusBadge = order.status === "completed" ? "🟢 مكتمل بنجاح" : order.status === "awaiting_delivery" ? "⏳ في انتظار التسليم" : order.status === "cancelled" ? "❌ ملغي ومسترجع" : order.status;
  const fulfillmentBadge = order.fulfillment_type === "ready_stock" ? "⚡ تسليم فوري (مخزون)" : "🛠️ تسليم بمساعدة البائع";

  const qty = Math.max(1, Number(order.quantity || 1));
  const unitPrice = Number(order.unit_price_piasters || order.total_piasters);
  const lines = [
    `🧾 **رقم الطلب:** #${order.id}`,
    `🔖 **مرجع الأوردر:** \`${order.order_ref}\``,
    `📦 **المنتج:** ${escMd(order.product_title || `#${order.product_id}`)}`,
    `📂 **التصنيف:** ${escMd(order.product_category || order.category || "عام")}`,
    `🔢 **الكمية:** ${qty}`,
    qty > 1 ? `💵 **سعر القطعة:** ${formatMoney(unitPrice)}` : "",
    `💰 **السعر الإجمالي:** ${formatMoney(order.total_piasters)}`,
    `⚡ **نوع التسليم:** ${fulfillmentBadge}`,
    `📌 **الحالة:** ${statusBadge}`,
    `📅 **تاريخ الإنشاء:** ${formatDateTime(order.created_at)}`,
    "",
    "👤 **بيانات العميل:**",
    `• الاسم: ${escMd(clientName)}`,
    `• معرف التليجرام: \`${order.user_id}\``,
    order.customer?.username ? `• اليوزر: @${escMd(order.customer.username)}` : "",
    "",
    `🏪 **التاجر المسؤول:** ${escMd(order.merchant?.display_name || order.merchant_id)}`,
  ];

  if (order.user_input_text) {
    lines.push("");
    lines.push("📝 **بيانات إدخال العميل (طلب الشراء):**");
    lines.push(`\`\`\`\n${order.user_input_text}\n\`\`\``);
  }

  if (order.delivery_text) {
    lines.push("");
    lines.push("🔑 **كود وبيانات التسليم المسلمة للعميل:**");
    lines.push(`\`\`\`\n${order.delivery_text}\n\`\`\``);
  }

  const rows = [
    [customerChatButton(order.customer, order.user_id, "💬 فتح شات العميل لإرسال المنتج")],
  ];
  if (order.status === "awaiting_delivery") {
    rows.push([
      { text: "📤 تسليم الطلب الآن للعميل", callback_data: `admin:deliver_order:${order.id}` },
      { text: "❌ إلغاء واسترجاع الرصيد", callback_data: `admin:refund_confirm:${order.id}` }
    ]);
  } else if (order.status === "completed") {
    rows.push([
      { text: "❌ إلغاء الطلب واسترجاع الرصيد للعميل", callback_data: `admin:refund_confirm:${order.id}` }
    ]);
  }

  rows.push([
    { text: "👤 عرض ملف العميل بالكامل", callback_data: `admin:customer_view:${order.user_id}` },
    { text: "🔙 عودة لسجل الطلبات", callback_data: "admin:orders:all:0" }
  ]);
  rows.push([{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }]);

  await safeEditOrSend(api, chatId, messageId, panel(`🧾 تفاصيل الطلب #${order.id}`, lines), {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows },
  });
}

async function notifyStaffAboutAssistedOrder(api, store, superAdmins, result) {
  const recipients = new Set([
    String(result.order.merchant_id),
    ...store.listSuperAdmins().filter((admin) => admin.status === "active").map((admin) => String(admin.telegram_id)),
  ]);
  const customer = store.getUser(result.order.user_id);
  const clientName = customer ? displayName(customer) : String(result.order.user_id);
  const qty = Math.max(1, Number(result.order.quantity || 1));
  const unitPrice = Number(result.order.unit_price_piasters || result.order.total_piasters);
  const text = panel("🚨 طلب يدوي جديد يحتاج تسليم", [
    `رقم الطلب: #${result.order.id}`,
    `مرجع الطلب: ${result.order.order_ref}`,
    `المنتج: ${result.product.title}`,
    `الكمية: ${qty}`,
    qty > 1 ? `سعر القطعة: ${formatMoney(unitPrice)}` : "",
    `المبلغ الإجمالي: ${formatMoney(result.order.total_piasters)}`,
    "",
    "👤 بيانات العميل:",
    `• الاسم: ${clientName}`,
    `• معرف التليجرام: ${result.order.user_id}`,
    customer?.username ? `• اليوزر: @${customer.username}` : "",
    "",
    "📝 متطلبات وبيانات المشتري:",
    result.order.user_input_text || "—",
  ]);
  const markup = {
    inline_keyboard: [
      [customerChatButton(customer, result.order.user_id, "💬 فتح شات العميل مباشرة")],
      [
        { text: "👁️ تفاصيل الطلب", callback_data: `merchant:order:${result.order.id}` },
        { text: "📤 تسليم الطلب الآن", callback_data: `merchant:deliver:${result.order.id}` },
      ],
    ]
  };
  for (const recipient of recipients) {
    await api.sendMessage(recipient, text, { reply_markup: markup }).catch(() => { });
  }
}

async function handlePurchaseResult(api, store, superAdmins, chatId, userId, result) {
  if (!result.ok) {
    if (result.reason === "insufficient_balance") {
      const keyboardRows = [
        [adminContactButton("📞 التواصل مع الأدمن للشحن")],
      ];
      if (topupsEnabled()) {
        keyboardRows.push([{ text: "💳 طرق الشحن اليدوي", callback_data: "main:topup" }]);
      }
      keyboardRows.push([{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }]);

      await api.sendMessage(chatId, panel("⚠️ رصيد المحفظة غير كافٍ", [
        `سعر الطلب: ${formatMoney(result.price)}`,
        `رصيدك الحالي: ${formatMoney(result.balance)}`,
        `المبلغ المطلوب إضافته: ${formatMoney(result.price - result.balance)}`,
        "",
        "💡 يرجى تحويل قيمة الطلب مباشرة أو شحن محفظتك لإتمام العملية.",
      ]), { reply_markup: { inline_keyboard: keyboardRows } });
      return;
    }
    if (result.reason === "sold_out") {
      const msg = result.requested && result.available !== undefined
        ? `عذراً، الكمية المطلوبة (${result.requested}) غير متوفرة. المتبقي في المخزون: ${result.available} قطعة فقط.`
        : "عذراً، هذا المنتج غير متوفر في المخزون حالياً.";
      await api.sendMessage(chatId, panel("🔴 نفد المخزون", [msg]), { reply_markup: homeKeyboard(false) });
      return;
    }
    await api.sendMessage(chatId, panel("❌ تعذر إتمام الطلب", ["المنتج غير متاح حالياً."]), { reply_markup: homeKeyboard(false) });
    return;
  }

  if (result.order.fulfillment_type === "ready_stock") {
    await api.sendMessage(chatId, panel("🎉 تم إتمام الشراء بنجاح!", [
      `رقم الطلب: #${result.order.id}`,
      `المنتج: ${result.product.title}`,
      `الكمية: ${result.order.quantity || 1} قطعة`,
      `الإجمالي: ${formatMoney(result.order.total_piasters)}`,
      `رصيدك الجديد: ${formatMoney(result.balance)}`,
      "",
      "🔑 وبيانات المنتج/الكود الخاص بك:",
      result.deliveryText,
    ]), { reply_markup: homeKeyboard(false) });
    return;
  }

  await notifyStaffAboutAssistedOrder(api, store, superAdmins, result);
  await api.sendMessage(chatId, panel("✅ تم استلام طلبك بنجاح", [
    `رقم الطلب: #${result.order.id}`,
    `المنتج: ${result.product.title}`,
    `الكمية: ${result.order.quantity || 1} قطعة`,
    `الإجمالي: ${formatMoney(result.order.total_piasters)}`,
    `رصيدك المتبقي: ${formatMoney(result.balance)}`,
    "سيقوم البائع بمراجعة متطلباتك وتسليم المنتج لك هنا فور الجاهزية.",
  ]), { reply_markup: homeKeyboard(false) });
}

async function deliverDirectOrderIfAny(api, store, superAdmins, userId, topup) {
  let directOrder = null;
  try {
    if (topup && topup.raw_response_json && topup.raw_response_json.startsWith("{")) {
      const meta = JSON.parse(topup.raw_response_json);
      directOrder = meta.directOrder || null;
    }
  } catch { }

  if (directOrder && directOrder.productId) {
    try {
      const purchaseResult = store.purchase(userId, directOrder.productId, { quantity: directOrder.quantity || 1 });
      await handlePurchaseResult(api, store, superAdmins, userId, userId, purchaseResult);
      return true;
    } catch (e) {
      console.error("[deliverDirectOrderIfAny] Error:", e.message);
    }
  }
  return false;
}

async function startManualTopup(api, store, chatId, userId, paymentMethod, amountPiasters) {
  const config = manualPaymentConfig(paymentMethod);
  if (!topupsEnabled() || !config) throw new Error("طريقة الدفع المختارة غير متاحة حالياً.");
  const topup = store.createManualTopup(userId, config.method, amountPiasters);
  store.setState(userId, "manual_topup_proof", { topupId: topup.id });
  await api.sendMessage(chatId, panel(`💳 شحن يدوي عبر ${config.label}`, [
    `المبلغ المطلوب: ${formatMoney(topup.amount_piasters)}`,
    `أرسل التحويل إلى: ${config.receiver}`,
    config.instructions || "أدخل بيانات التحويل الصحيحة ثم احتفظ بالإيصال.",
    "",
    "بعد التحويل أرسل سكرين شوت أو ملف الإيصال هنا. سيصل تلقائياً إلى الأدمن للمراجعة، ثم يضاف الرصيد يدوياً بعد الاعتماد.",
  ]), { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
}

function receiptFromMessage(message = {}) {
  if (Array.isArray(message.photo) && message.photo.length) {
    return { kind: "photo", fileId: message.photo[message.photo.length - 1].file_id };
  }
  if (message.document?.file_id) return { kind: "document", fileId: message.document.file_id };
  return null;
}

async function notifyAdminsAboutManualTopup(api, store, topup) {
  const admins = store.listSuperAdmins().filter((admin) => admin.status === "active");
  const caption = panel("🧾 إثبات شحن يدوي جديد", [
    `رقم الطلب: #${topup.id}`,
    `العميل: ${topup.user_id}`,
    `الطريقة: ${topup.payment_method === "wallet" ? "المحفظة" : "Binance"}`,
    `المبلغ المطلوب: ${formatMoney(topup.amount_piasters)}`,
    "راجع قيمة التحويل والإثبات قبل الاعتماد.",
  ]);
  const options = {
    caption,
    reply_markup: {
      inline_keyboard: [
        [{ text: "✅ اعتماد وإضافة الرصيد", callback_data: `admin:approve_manual_topup:${topup.id}` }],
        [{ text: "❌ رفض مع سبب", callback_data: `admin:reject_manual_topup:${topup.id}` }],
      ],
    },
  };
  await Promise.allSettled(admins.map((admin) => (
    topup.proof_kind === "photo"
      ? api.sendPhoto(admin.telegram_id, topup.proof_file_id, options)
      : api.sendDocument(admin.telegram_id, topup.proof_file_id, options)
  )));
}

async function handleManualTopupReceipt(api, store, chatId, userId, state, message) {
  if (state.state !== "manual_topup_proof") return false;
  const receipt = receiptFromMessage(message);
  if (!receipt) {
    await api.sendMessage(chatId, "📎 أرسل سكرين شوت أو ملف الإيصال فقط، أو استخدم /cancel للإلغاء.");
    return true;
  }
  const topup = store.submitManualTopupProof(userId, state.data.topupId, receipt);
  store.clearState(userId);
  await notifyAdminsAboutManualTopup(api, store, topup);
  await api.sendMessage(chatId, panel("✅ تم إرسال إثبات التحويل", [
    `رقم الطلب: #${topup.id}`,
    "سيقوم الأدمن بمراجعة الإيصال. ستصلك رسالة عند اعتماد أو رفض الطلب.",
  ]), { reply_markup: homeKeyboard(false) });
  return true;
}

async function handleStateMessage(api, store, superAdmins, chatId, from, state, text) {
  const userId = String(from.id);
  const stf = staffStatus(store, superAdmins, userId);

  if (state.state === "manual_topup_amount") {
    const amount = parseMoneyToPiasters(text);
    store.clearState(userId);
    await startManualTopup(api, store, chatId, userId, state.data.paymentMethod, amount);
    return;
  }

  if (state.state === "auto_topup_amount_wallet" || state.state === "auto_topup_amount") {
    const amount = parseMoneyToPiasters(text);
    const receiver = autoTopupReceiver();
    const topup = store.createAutoTopup(userId, amount, "wallet", receiver);

    // If pre-arrival SMS transfer was found (arrived up to 5 minutes before), credit immediately!
    if (topup.autoClaimed) {
      store.clearState(userId);
      const delivered = await deliverDirectOrderIfAny(api, store, superAdmins, userId, topup);
      if (delivered) return;
      const senderPhone = topup.transfer?.sender_phone || topup.sender_identifier || "";
      const trxId = topup.transfer?.trx_id ? topup.transfer.trx_id.replace(/^[^_]+_/, "") : "مكتمل";
      const lines = [
        `💵 المبلغ المضاف: **${formatMoney(topup.amount_piasters)}**`,
        `📱 وسيلة الدفع: المحفظة الإلكترونية`,
        senderPhone ? `📱 رقم المحول: ${senderPhone}` : "",
        `💰 رصيدك الحالي: **${formatMoney(topup.balance)}**`,
      ].filter(Boolean);
      await api.sendMessage(chatId, panel("🎉 تم شحن رصيدك بنجاح!", lines), {
        reply_markup: homeKeyboard(false),
      });
      return;
    }

    store.setState(userId, "auto_topup_sender_phone", { topupId: topup.id });
    const registeredPhoneLine = topup.sender_identifier
      ? `\n📱 رقم هاتفك المسجل للتحويل: \`${topup.sender_identifier}\` (إذا كنت ستحوّل من رقم آخر، أرسله هنا)`
      : "";
    const lines = [
      `💵 المبلغ المطلوب تحويله بالضبط: **${formatMoney(topup.amount_piasters)}**`,
      `📱 رقم المحفظة: \`${receiver}\`${registeredPhoneLine}`,
      "",
      "📌 خطوات إتمام الشحن:",
      "1. حوّل المبلغ المحدد أعلاه من أي محفظة إلكترونية إلى رقم المحفظة.",
      "2. بعد التحويل، **أرسل رقم الموبايل الذي حوّلت منه فقط** (مثال: `01012345678`) هنا في المحادثة.",
      "3. سيتم التحقق من التحويل وإضافة الرصيد إلى حسابك فوراً.",
    ];
    await api.sendMessage(chatId, panel("📱 شحن رصيد عبر المحفظة الإلكترونية", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "✅ تم التحويل - تأكيد برقم الموبايل", callback_data: `auto_topup_confirm_phone:${topup.id}` }],
          [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
        ],
      },
    });
    return;
  }

  if (state.state === "auto_topup_amount_instapay") {
    const amount = parseMoneyToPiasters(text);
    const instapayReceiver = String(process.env.AUTO_TOPUP_WALLET_RECEIVER || process.env.AUTO_TOPUP_INSTAPAY_RECEIVER || "01000000000").trim();
    const topup = store.createAutoTopup(userId, amount, "instapay", instapayReceiver);
    store.setState(userId, "auto_topup_sender_name", { topupId: topup.id });
    const lines = [
      `💵 المبلغ المطلوب تحويله بالضبط: **${formatMoney(topup.amount_piasters)}**`,
      `📱 رقم المحفظة للتحويل عبر إنستاباي: \`${instapayReceiver}\``,
      "",
      "📌 خطوات إتمام الشحن والتأكيد بالاسم:",
      `1. افتح تطبيق إنستاباي وحوّل المبلغ المحدد أعلاه إلى رقم المحفظة \`${instapayReceiver}\`.`,
      "2. بعد التحويل، **أرسل اسم حسابك المسجل في إنستاباي** (ثنائي أو ثلاثي) هنا في المحادثة مباشرة.",
      "3. سيقوم البوت بمطابقة الاسم والمبلغ وإضافة رصيدك فوراً في ثوانٍ.",
    ];
    await api.sendMessage(chatId, panel("⚡ شحن رصيد فوري عبر إنستاباي (للمحفظة)", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "✅ تم التحويل - تأكيد بالاسم", callback_data: `auto_topup_confirm_name:${topup.id}` }],
          [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
        ],
      },
    });
    return;
  }

  if (state.state === "auto_topup_amount_binance") {
    const amountPiasters = parseMoneyToPiasters(text);
    store.clearState(userId);
    const usdtAmount = binancePayClient.calculateUsdtFromEgp(amountPiasters);
    const topup = store.createAutoTopup(userId, amountPiasters, "binance_pay", "Binance Pay");

    if (binancePayClient.isConfigured()) {
      try {
        const orderResult = await binancePayClient.createOrder({
          merchantTradeNo: topup.provider_order_id,
          orderAmount: usdtAmount,
          currency: "USDT",
          goodsName: `AI Studio Top-up #${topup.id}`,
        });

        const lines = [
          `💵 المبلغ المطلوب إضافته: **${formatMoney(topup.amount_piasters)}**`,
          `🪙 قيمة الدفع بـ USDT: **${usdtAmount.toFixed(2)} USDT**`,
          `🧾 رقم الطلب: \`${topup.provider_order_id}\``,
          "",
          "📌 طريقة الدفع المباشر:",
          "1. اضغط على زر [🔗 فتح رابط الدفع في Binance] بالأسفل للدفع في ثوانٍ.",
          "2. بعد إتمام الدفع، اضغط على زر [🔄 تأكيد واستلام الرصيد فوراً] ليتحقق البوت ويشحن رصيدك تلقائياً.",
        ];

        const inlineRows = [];
        if (orderResult.checkoutUrl || orderResult.universalUrl) {
          inlineRows.push([{ text: "🔗 فتح رابط الدفع في Binance", url: orderResult.universalUrl || orderResult.checkoutUrl }]);
        }
        inlineRows.push([{ text: "🔄 تأكيد واستلام الرصيد فوراً", callback_data: `binance_pay_check:${topup.id}` }]);
        inlineRows.push([{ text: "❌ إلغاء", callback_data: "flow:cancel" }]);

        await api.sendMessage(chatId, panel("🪙 فاتورة دفع Binance Pay الفورية", lines), {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: inlineRows },
        });
        return;
      } catch (err) {
        log.error("binance", "Failed to create Binance Pay order: " + err.message);
      }
    }

    // Fallback if Binance Pay API is not configured
    const binanceReceiver = String(process.env.MANUAL_BINANCE_RECEIVER || "1221301796").trim();
    const lines = [
      `💵 المبلغ المطلوب: **${formatMoney(topup.amount_piasters)}** (${usdtAmount.toFixed(2)} USDT)`,
      `🆔 معرف باينانس Binance UID: \`${binanceReceiver}\``,
      "",
      "📌 خطوات الإيداع:",
      `1. قم بتحويل المبلغ المحدد إلى معرّف باينانس (UID): \`${binanceReceiver}\`.`,
      "2. بعد إتمام التحويل، **تواصل مباشرة مع الدعم لإضافة الرصيد لحسابك يدوياً**.",
    ];
    await api.sendMessage(chatId, panel("🪙 شحن عبر Binance Pay (تحويل UID)", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [adminContactButton("📞 التواصل مع الدعم لإضافة الرصيد")],
          [{ text: "🧾 إرسال إثبات التحويل (صورة)", callback_data: "topup_select:binance" }],
          [{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }],
        ],
      },
    });
    return;
  }

  if (state.state === "auto_topup_sender_phone") {
    const topupId = state.data.topupId;
    const cleanSender = text.trim();
    try {
      const result = store.verifyAndClaimSmsTopup(userId, topupId, cleanSender);
      if (result.ok) {
        store.clearState(userId);
        const delivered = await deliverDirectOrderIfAny(api, store, superAdmins, userId, result.topup);
        if (delivered) return;
        const senderPhone = result.transfer?.sender_phone || cleanSender;
        const trxId = result.transfer?.trx_id ? result.transfer.trx_id.replace(/^[^_]+_/, "") : "مكتمل";
        const lines = [
          `💵 المبلغ المضاف: **${formatMoney(result.topup.amount_piasters)}**`,
          `📱 رقم المحول: ${senderPhone}`,
          `🧾 كود العملية: ${trxId}`,
          `💰 رصيدك الحالي: **${formatMoney(result.balance)}**`,
        ];
        await api.sendMessage(chatId, panel("🎉 تم شحن رصيدك بنجاح!", lines), {
          reply_markup: homeKeyboard(false),
        });
        return;
      }

      // Not found yet
      const lines = [
        `المبلغ المطلوب: ${formatMoney(result.topup.amount_piasters)}`,
        `الرقم المدخل: ${cleanSender}`,
        "",
        "⏳ لم يتم العثور على إشعار التحويل حتى الآن.",
        "💡 إذا كنت قد حوّلت للتو، قد تستغرق شبكة المحفظة من 30 إلى 60 ثانية لوصول إشعار الـ SMS.",
        "يمكنك الانتظار ثوانٍ ثم الضغط على زر [🔄 إعادة الفحص الآن]، أو تأكد من إدخال الرقم الصحيح.",
      ];
      await api.sendMessage(chatId, panel("⏳ في انتظار إشعار التحويل", lines), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة الفحص الآن", callback_data: `auto_topup_retry_phone:${topupId}` }],
            [{ text: "✏️ تعديل رقم الهاتف المحول منه", callback_data: `auto_topup_confirm_phone:${topupId}` }],
            [{ text: "❌ إلغاء الطلب", callback_data: "flow:cancel" }],
          ],
        },
      });
      return;
    } catch (err) {
      await api.sendMessage(chatId, `⚠️ ${err.message}`, {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة", callback_data: `auto_topup_confirm_phone:${topupId}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ],
        },
      });
      return;
    }
  }

  if (state.state === "auto_topup_sender_name" || state.state === "auto_topup_sender_instapay_phone") {
    const topupId = state.data.topupId;
    const cleanSender = text.trim();
    try {
      const result = store.verifyAndClaimInstaPayTopup(userId, topupId, cleanSender);
      if (result.ok) {
        store.clearState(userId);
        const delivered = await deliverDirectOrderIfAny(api, store, superAdmins, userId, result.topup);
        if (delivered) return;
        const senderIdentifier = result.transfer?.sender_name || result.transfer?.sender_phone || cleanSender;
        const trxId = result.transfer?.trx_id ? result.transfer.trx_id.replace(/^[^_]+_/, "") : "مكتمل";
        const lines = [
          `💵 المبلغ المضاف: **${formatMoney(result.topup.amount_piasters)}**`,
          `👤 المحوِّل: ${senderIdentifier}`,
          `🧾 كود العملية / المرجع: ${trxId}`,
          `💰 رصيدك الحالي: **${formatMoney(result.balance)}**`,
        ];
        await api.sendMessage(chatId, panel("🎉 تم شحن رصيدك عبر إنستاباي بنجاح!", lines), {
          reply_markup: homeKeyboard(false),
        });
        return;
      }

      // Not found yet
      const lines = [
        `المبلغ المطلوب: ${formatMoney(result.topup.amount_piasters)}`,
        `الاسم المدخل: ${cleanSender}`,
        "",
        "⏳ لم يتم العثور على إشعار تحويل إنستاباي مطابق لهذا الاسم والمبلغ حتى الآن.",
        "💡 تأكد من إرسال **اسم حسابك المسجل في إنستاباي بالكامل** (ثنائي أو ثلاثي، بالعربي أو الإنجليزي كما يظهر في رسالة التحويل)، أو انتظر ثوانٍ واضغط إعادة الفحص:",
      ];
      await api.sendMessage(chatId, panel("⏳ في انتظار إشعار إنستاباي", lines), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة الفحص الآن", callback_data: `auto_topup_retry_name:${topupId}` }],
            [{ text: "✏️ تعديل الاسم", callback_data: `auto_topup_confirm_name:${topupId}` }],
            [{ text: "❌ إلغاء الطلب", callback_data: "flow:cancel" }],
          ],
        },
      });
      return;
    } catch (err) {
      await api.sendMessage(chatId, `⚠️ ${err.message}`, {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة بالاسم", callback_data: `auto_topup_confirm_name:${topupId}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ],
        },
      });
      return;
    }
  }

  if (state.state === "manual_topup_proof") {
    await api.sendMessage(chatId, "📎 أرسل سكرين شوت أو ملف الإيصال فقط، أو استخدم /cancel للإلغاء.");
    return;
  }

  if (state.state === "buy_custom_qty") {
    const rawQty = text.trim();
    const qty = parseInt(rawQty, 10);
    const product = store.getProduct(state.data.productId);
    if (!product || product.status !== "active") {
      store.clearState(userId);
      await api.sendMessage(chatId, "⚠️ المنتج غير متوفر حالياً.", { reply_markup: homeKeyboard(false) });
      return;
    }
    const maxQty = product.fulfillment_type === "ready_stock" ? (product.available_stock || 1) : 99;
    if (isNaN(qty) || qty <= 0) {
      await api.sendMessage(chatId, "⚠️ يرجى إرسال رقم صحيح للكمية (مثال: 2 أو 5):", {
        reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] }
      });
      return;
    }
    if (qty > maxQty) {
      await api.sendMessage(chatId, `⚠️ أقصى كمية متاحة حالياً هي ${maxQty} قطعة. يرجى إدخال كمية مناسبة:`, {
        reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] }
      });
      return;
    }
    store.clearState(userId);
    await showCheckoutMenu(api, store, chatId, userId, product, qty);
    return;
  }

  if (state.state === "direct_order_phone") {
    const cleanSender = text.trim();
    if (!cleanSender) {
      await api.sendMessage(chatId, "⚠️ يرجى إرسال رقم الموبايل الذي حوّلت منه فقط (مثال: 01012345678):");
      return;
    }
    try {
      const claimRes = store.verifyAndClaimSmsTopup(userId, state.data.topupId, cleanSender);
      if (claimRes.ok) {
        store.clearState(userId);
        const purchaseRes = store.purchase(userId, state.data.productId, { quantity: state.data.quantity });
        await handlePurchaseResult(api, store, superAdmins, chatId, userId, purchaseRes);
        return;
      }
      await api.sendMessage(chatId, panel("⏳ في انتظار إشعار التحويل", [
        claimRes.error || "لم يتم العثور على تحويل مطابق بهذا الرقم والمبلغ حتى الآن.",
        "تأكد من رقم الموبايل المحوَّل منه أو انتظر ثوانٍ وأعد إرسال الرقم.",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة برقم الموبايل", callback_data: `direct_pay:wallet:${state.data.productId}:${state.data.quantity}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ]
        }
      });
      return;
    } catch (err) {
      await api.sendMessage(chatId, panel("⚠️ تعذر التحقق من التحويل", [
        err.message || "يرجى إدخال رقم الموبايل المحوَّل منه فقط بشكل صحيح (مثال: 01012345678).",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة بالرقم", callback_data: `direct_pay:wallet:${state.data.productId}:${state.data.quantity}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ]
        }
      });
      return;
    }
  }

  if (state.state === "direct_order_instapay_name") {
    const cleanSender = text.trim();
    if (!cleanSender) {
      await api.sendMessage(chatId, "⚠️ يرجى إرسال الاسم الثنائي (كلمتين على الأقل) لحسابك المسجل في إنستاباي:");
      return;
    }
    try {
      const claimRes = store.verifyAndClaimInstaPayTopup(userId, state.data.topupId, cleanSender);
      if (claimRes.ok) {
        store.clearState(userId);
        const purchaseRes = store.purchase(userId, state.data.productId, { quantity: state.data.quantity });
        await handlePurchaseResult(api, store, superAdmins, chatId, userId, purchaseRes);
        return;
      }
      await api.sendMessage(chatId, panel("⏳ في انتظار إشعار إنستاباي", [
        claimRes.error || "لم يتم العثور على تحويل مطابق بهذا الاسم الثنائي والمبلغ حتى الآن.",
        "تأكد من إرسال الاسم الثنائي (كلمتين على الأقل) كما يظهر في حسابك بإنستاباي، أو انتظر ثوانٍ وأعد الإرسال.",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة بالاسم الثنائي", callback_data: `direct_pay:instapay:${state.data.productId}:${state.data.quantity}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ]
        }
      });
      return;
    } catch (err) {
      await api.sendMessage(chatId, panel("⚠️ تعذر التحقق من تحويل إنستاباي", [
        err.message || "يرجى إرسال الاسم الثنائي (كلمتين على الأقل) كما يظهر في حسابك بإنستاباي.",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة المحاولة بالاسم الثنائي", callback_data: `direct_pay:instapay:${state.data.productId}:${state.data.quantity}` }],
            [{ text: "❌ إلغاء", callback_data: "flow:cancel" }],
          ]
        }
      });
      return;
    }
  }

  if (state.state === "search_query") {
    store.clearState(userId);
    const results = store.searchProducts(text);
    if (!results.length) {
      await api.sendMessage(chatId, panel("🔍 نتائج البحث", [`لم يتم العثور على منتجات باسم \"${text}\"`, "جرب كلمة بحث أخرى."]), { reply_markup: homeKeyboard(false) });
      return;
    }
    await api.sendMessage(chatId, panel("🔍 نتائج البحث", [`تم العثور على ${results.length} منتج:`]), { reply_markup: productListKeyboard(results) });
    return;
  }

  if (state.state === "assisted_input") {
    store.clearState(userId);
    const result = store.purchase(userId, state.data.productId, { userInput: text, quantity: state.data.quantity || 1 });
    await handlePurchaseResult(api, store, superAdmins, chatId, userId, result);
    return;
  }

  if (!stf.isSuperAdmin && !stf.isMerchant) return false;

  if (state.state === "merchant_product_title") {
    store.setState(userId, "merchant_product_category", { title: text });
    await api.sendMessage(chatId, "🏷️ أرسل تصنيف/قسم المنتج (مثال: حسابات، خدمات، ألعاب):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }
  if (state.state === "merchant_product_category") {
    store.setState(userId, "merchant_product_description", { ...state.data, category: text });
    await api.sendMessage(chatId, "📝 أرسل وصف المنتج والتفاصيل للمشتري:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }
  if (state.state === "merchant_product_description") {
    store.setState(userId, "merchant_product_price", { ...state.data, description: text });
    await api.sendMessage(chatId, `💵 أرسل سعر المنتج بـ ${currencyCode()} (مثال: 50 أو 100):`, { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }
  if (state.state === "merchant_product_price") {
    const pricePiasters = parseMoneyToPiasters(text);
    store.setState(userId, "merchant_product_type", { ...state.data, pricePiasters });
    await api.sendMessage(chatId, "⚡ اختر نوع التسليم للمنتج:", { reply_markup: productTypeKeyboard() });
    return;
  }

  if (state.state === "merchant_stock") {
    const items = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const before = store.getProduct(state.data.productId)?.available_stock || 0;
    const result = store.addStock(userId, state.data.productId, items);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🎉 تم إضافة المخزون بنجاح!", [
      `الكمية المضافة: ${result.added} قطعة`,
      `المخزون الكلي المتاح الآن: ${result.product.available_stock} قطعة`,
      before === 0 ? "🟢 المنتج أصبح نشطاً ومعروضاً للبيع في المتجر الآن!" : "",
    ]), { reply_markup: homeKeyboard(true) });
    return;
  }

  if (state.state === "merchant_edit_price") {
    const product = store.updateProductPrice(userId, state.data.productId, parseMoneyToPiasters(text));
    store.clearState(userId);
    await api.sendMessage(chatId, panel("✏️ تم تحديث السعر بنجاح", [
      `المنتج: #${product.id} ${product.title}`,
      `السعر الجديد: ${formatMoney(product.price_piasters)}`,
    ]), { reply_markup: merchantProductKeyboard(product, store.isDiscountActive(product)) });
    return;
  }

  if (state.state === "merchant_edit_title") {
    const product = store.updateProductDetails(userId, state.data.productId, { title: text });
    store.clearState(userId);
    await api.sendMessage(chatId, panel("✏️ تم تحديث اسم المنتج", [
      `المنتج: #${product.id} ${product.title}`,
    ]), { reply_markup: merchantProductKeyboard(product, store.isDiscountActive(product)) });
    return;
  }

  if (state.state === "merchant_edit_desc") {
    const product = store.updateProductDetails(userId, state.data.productId, { description: text });
    store.clearState(userId);
    await api.sendMessage(chatId, panel("✏️ تم تحديث وصف المنتج", [
      `المنتج: #${product.id} ${product.title}`,
      "",
      product.description,
    ]), { reply_markup: merchantProductKeyboard(product, store.isDiscountActive(product)) });
    return;
  }

  if (state.state === "merchant_edit_category") {
    const product = store.updateProductDetails(userId, state.data.productId, { category: text });
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🏷️ تم تحديث تصنيف المنتج", [
      `المنتج: #${product.id} ${product.title}`,
      `التصنيف الجديد: ${product.category}`,
    ]), { reply_markup: merchantProductKeyboard(product, store.isDiscountActive(product)) });
    return;
  }

  if (state.state === "merchant_set_discount") {
    const parts = String(text || "").trim().split(/\s+/);
    if (parts.length < 2) {
      await api.sendMessage(chatId, "⚠️ أرسل السعر بعد الخصم ثم عدد الساعات (مثال: `80 24` يعني 80 جنيه لمدة 24 ساعة):", { parse_mode: "Markdown" });
      return;
    }
    const discPiasters = parseMoneyToPiasters(parts[0]);
    const hours = Number(parts[1]);
    const product = store.setProductDiscount(userId, state.data.productId, discPiasters, hours);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🔥 تم تفعيل الخصم المؤقت بنجاح!", [
      `المنتج: #${product.id} ${product.title}`,
      `السعر الأصلي: ${formatMoney(product.price_piasters)}`,
      `السعر بعد الخصم: ${formatMoney(product.discount_price_piasters)}`,
      `المدة: ${hours} ساعة`,
      `ينتهي في: ${formatDateTime(product.discount_ends_at)}`,
    ]), { reply_markup: merchantProductKeyboard(product, store.isDiscountActive(product)) });
    return;
  }

  if (state.state === "merchant_delivery") {
    const order = store.deliverOrder(userId, state.data.orderId, text);
    store.clearState(userId);
    await api.sendMessage(order.user_id, panel("🎉 تم تسليم طلبك!", [
      `رقم الطلب: #${order.id}`,
      `المنتج: ${order.product_title}`,
      "",
      "🔑 التسليم والنتيجة:",
      order.delivery_text,
    ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
    await api.sendMessage(chatId, panel("✅ تم التسليم", [`الطلب #${order.id} تم تحديثه كمكتمل.`]), { reply_markup: homeKeyboard(true) });
    return;
  }

  if (!stf.isSuperAdmin) return false;

  if (state.state === "admin_add_merchant") {
    const [targetId, ...nameParts] = String(text || "").trim().split(/\s+/);
    const name = nameParts.join(" ") || `تاجر ${targetId}`;
    const merchant = store.addMerchant(userId, targetId, { displayName: name });
    store.clearState(userId);
    await api.sendMessage(chatId, panel("👤 تم إضافة التاجر", [`ID: ${merchant.telegram_id}`, `الاسم: ${merchant.display_name || name}`]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_add_admin") {
    const [targetId, ...nameParts] = String(text || "").trim().split(/\s+/);
    const name = nameParts.join(" ") || `أدمن ${targetId}`;
    const admin = store.addSuperAdmin(userId, targetId, { displayName: name });
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🛡️ تم إضافة الأدمن", [`ID: ${admin.telegram_id}`, `الاسم: ${admin.display_name || name}`]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_remove_merchant") {
    const targetId = store.resolveUserId(text);
    if (!targetId) throw new Error("⚠️ لم يتم العثور على التاجر.");
    store.deactivateMerchant(userId, targetId);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("➖ تم إيقاف التاجر", [`ID: ${targetId}`, "تم إيقاف منتجاته النشطة وحفظ السجل السابق."]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_remove_admin") {
    const targetId = store.resolveUserId(text);
    if (!targetId) throw new Error("⚠️ لم يتم العثور على الأدمن.");
    store.deactivateSuperAdmin(userId, targetId);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("⛔ تم إيقاف الأدمن", [`ID: ${targetId}`, "تم تعطيل صلاحياته وإيقاف منتجاته النشطة مع حفظ السجل السابق."]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_reject_manual_topup") {
    const topup = store.rejectManualTopup(userId, state.data.topupId, text);
    store.clearState(userId);
    await api.sendMessage(topup.user_id, panel("❌ تم رفض إثبات الشحن", [
      `رقم الطلب: #${topup.id}`,
      `السبب: ${topup.reviewer_note}`,
      "يمكنك بدء طلب شحن جديد بعد مراجعة بيانات التحويل.",
    ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
    await api.sendMessage(chatId, panel("❌ تم رفض طلب الشحن", [`رقم الطلب: #${topup.id}`]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_credit") {
    const [targetInput, amountInput, ...noteParts] = String(text || "").trim().split(/\s+/);
    const targetId = store.resolveUserId(targetInput);
    if (!targetId) throw new Error("⚠️ لم يتم العثور على المستخدم.");
    const creditAmount = parseMoneyToPiasters(amountInput);
    const noteText = noteParts.join(" ") || "شحن يدوي من الأدمن";
    const balance = store.adminCreditUser(userId, targetId, creditAmount, noteText);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("💵 تم إضافة الرصيد بنجاح", [`المستخدم: ${targetId}`, `رصيده الحالي: ${formatMoney(balance)}`]), { reply_markup: adminKeyboard(true) });
    // إشعار المستخدم بشحن رصيده
    await api.sendMessage(targetId, panel("💰 تم شحن رصيدك!", [
      `تم إضافة ${formatMoney(creditAmount)} إلى محفظتك.`,
      `رصيدك الحالي: ${formatMoney(balance)}`,
      noteText !== "شحن يدوي من الأدمن" ? `ملاحظة: ${noteText}` : "",
    ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
    return;
  }

  if (state.state === "admin_zero") {
    const targetId = store.resolveUserId(text);
    if (!targetId) throw new Error("⚠️ لم يتم العثور على المستخدم.");
    store.adminZeroBalance(userId, targetId);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🔄 تم تصفير الرصيد بنجاح", [`المستخدم: ${targetId}`]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_custom_price") {
    const [targetInput, productIdInput, priceInput, ...noteParts] = String(text || "").trim().split(/\s+/);
    const targetId = store.resolveUserId(targetInput);
    if (!targetId) throw new Error("⚠️ لم يتم العثور على المستخدم.");
    const override = store.setUserPriceOverride(userId, targetId, Number(productIdInput), parseMoneyToPiasters(priceInput), noteParts.join(" "));
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🏷️ تم حفظ السعر الخاص", [
      `المستخدم: ${override.user_id}`,
      `المنتج: #${override.product_id}`,
      `السعر المخصص: ${formatMoney(override.price_piasters)}`,
    ]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_broadcast") {
    store.clearState(userId);
    const userIds = store.getAllUserIds();
    await api.sendMessage(chatId, `⏳ جاري إرسال الرسالة الجماعية إلى ${userIds.length} عضو...`);
    let successCount = 0;
    let failCount = 0;
    for (const targetId of userIds) {
      try {
        await api.sendMessage(targetId, panel("📢 رسالة إدارية هامة", [text]));
        successCount += 1;
      } catch {
        failCount += 1;
      }
      await sleep(100);
    }
    await api.sendMessage(chatId, panel("📢 اكتمل إرسال الرسالة الجماعية!", [
      `إجمالي الأعضاء: ${userIds.length}`,
      `✅ تم الإرسال بنجاح إلى: ${successCount} عضو`,
      `❌ تعذر الإرسال إلى: ${failCount} عضو (أو قام بإيقاف البوت)`,
    ]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (state.state === "admin_search_order") {
    store.clearState(userId);
    const order = store.searchOrder(text);
    if (!order) {
      await api.sendMessage(chatId, panel("🔍 نتيجة البحث عن الأوردر", [
        `⚠️ لم يتم العثور على أي أوردر بالرقم أو الكود: "${text}"`,
        "تأكد من كتابة الرقم بشكل صحيح (مثال: 12 أو #12 أو ORD-...).",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة البحث", callback_data: "admin:search_order" }],
            [{ text: "📦 سجل جميع الطلبات", callback_data: "admin:orders:all:0" }],
            [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
          ],
        },
      });
      return;
    }
    await showAdminOrderView(api, store, chatId, order.id);
    return;
  }

  if (state.state === "admin_search_customer") {
    store.clearState(userId);
    const cleanSearch = text.trim();
    const { total, customers } = store.listCustomers({ limit: 10, offset: 0, search: cleanSearch });
    if (!total || !customers.length) {
      await api.sendMessage(chatId, panel("🔍 نتيجة البحث عن العميل", [
        `⚠️ لم يتم العثور على أي عميل يطابق: "${cleanSearch}"`,
        "تأكد من كتابة الـ ID أو اليوزرنيم أو الاسم بشكل صحيح.",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 إعادة البحث", callback_data: "admin:search_customer" }],
            [{ text: "👥 سجل جميع العملاء", callback_data: "admin:customers:0" }],
            [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
          ],
        },
      });
      return;
    }

    if (total === 1) {
      await showAdminCustomerView(api, store, chatId, customers[0].telegram_id);
      return;
    }

    await showAdminCustomers(api, store, chatId, null, 0, cleanSearch);
    return;
  }

  if (state.state === "admin_credit_direct") {
    const targetId = state.data.targetId;
    const [amountInput, ...noteParts] = String(text || "").trim().split(/\s+/);
    const creditAmount = parseMoneyToPiasters(amountInput);
    const noteText = noteParts.join(" ") || "شحن مباشر من الإدارة";
    const balance = store.adminCreditUser(userId, targetId, creditAmount, noteText);
    store.clearState(userId);
    await api.sendMessage(chatId, panel("💵 تم إضافة الرصيد بنجاح", [
      `العميل: \`${targetId}\``,
      `المبلغ المضاف: **${formatMoney(creditAmount)}**`,
      `رصيده الحالي: **${formatMoney(balance)}**`,
      `الملاحظة: ${noteText}`,
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "👤 عرض ملف العميل", callback_data: `admin:customer_view:${targetId}` }],
          [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
        ],
      },
    });
    await api.sendMessage(targetId, panel("💰 تم شحن رصيدك!", [
      `تم إضافة **${formatMoney(creditAmount)}** إلى محفظتك.`,
      `رصيدك الحالي: **${formatMoney(balance)}**`,
      noteText !== "شحن مباشر من الإدارة" ? `ملاحظة: ${noteText}` : "",
    ]), { parse_mode: "Markdown", reply_markup: homeKeyboard(false) }).catch(() => { });
    return;
  }

  if (state.state === "admin_custom_price_direct") {
    const targetId = state.data.targetId;
    const [productIdInput, priceInput, ...noteParts] = String(text || "").trim().split(/\s+/);
    const override = store.setUserPriceOverride(userId, targetId, Number(productIdInput), parseMoneyToPiasters(priceInput), noteParts.join(" "));
    store.clearState(userId);
    await api.sendMessage(chatId, panel("🏷️ تم حفظ السعر الخاص للعميل", [
      `العميل: \`${override.user_id}\``,
      `المنتج: #${override.product_id}`,
      `السعر المخصص: **${formatMoney(override.price_piasters)}**`,
      override.note ? `الملاحظة: ${override.note}` : "",
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "👤 عرض ملف العميل", callback_data: `admin:customer_view:${targetId}` }],
          [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
        ],
      },
    });
    return;
  }

  if (state.state === "admin_msg_user_direct") {
    const targetId = state.data.targetId;
    store.clearState(userId);
    try {
      await api.sendMessage(targetId, panel("💬 رسالة من إدارة المتجر", [text]), { reply_markup: homeKeyboard(false) });
      await api.sendMessage(chatId, panel("✅ تم إرسال الرسالة للعميل", [
        `العميل: \`${targetId}\``,
        "تم تسليم الرسالة في المحادثة بنجاح.",
      ]), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "👤 عرض ملف العميل", callback_data: `admin:customer_view:${targetId}` }],
            [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
          ],
        },
      });
    } catch (err) {
      await api.sendMessage(chatId, `❌ تعذر إرسال الرسالة للعميل (${err.message}). قد يكون قام بحظر البوت.`, {
        reply_markup: { inline_keyboard: [[{ text: "👤 عودة لملف العميل", callback_data: `admin:customer_view:${targetId}` }]] },
      });
    }
    return;
  }

  if (state.state === "admin_deliver_order") {
    const order = store.deliverOrder(userId, state.data.orderId, text);
    store.clearState(userId);
    await api.sendMessage(order.user_id, panel("🎉 تم تسليم طلبك!", [
      `رقم الطلب: #${order.id}`,
      `المنتج: ${order.product_title}`,
      "",
      "🔑 التسليم والنتيجة:",
      order.delivery_text,
    ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
    await api.sendMessage(chatId, panel("✅ تم تسليم الطلب بنجاح", [
      `الطلب #${order.id} تم تحديثه كمكتمل وتسليمه للعميل بنجاح.`,
    ]), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔍 عرض تفاصيل الطلب", callback_data: `admin:order_view:${order.id}` }],
          [{ text: "🔙 عودة لسجل الطلبات", callback_data: "admin:orders:all:0" }],
          [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
        ],
      },
    });
    return;
  }

  return false;
}

async function handleMessage(api, store, superAdmins, message) {
  const chatId = message.chat?.id;
  const from = message.from || {};
  if (!chatId || !from.id) return;
  const userId = store.ensureUser(from);
  const text = String(message.text || "").trim();
  const pendingState = store.getState(userId);

  if (pendingState && (message.photo || message.document)) {
    try {
      const handled = await handleManualTopupReceipt(api, store, chatId, userId, pendingState, message);
      if (handled) return;
    } catch (error) {
      await api.sendMessage(chatId, error.message || "⚠️ حدث خطأ ما.", { reply_markup: homeKeyboard(false) });
      return;
    }
  }

  const stf = staffStatus(store, superAdmins, userId);
  const isMaint = store.getMaintenanceMode();
  if (isMaint && !stf.isSuperAdmin && !stf.isMerchant) {
    const lang = store.getUserLanguage(userId);
    await api.sendMessage(chatId, t("maintenance_alert", lang)).catch(() => { });
    return;
  }

  if (!stf.isSuperAdmin && !stf.isMerchant) {
    const joinCheck = await checkMandatoryJoin(api, userId);
    if (!joinCheck.ok) {
      await sendMandatoryJoinPrompt(api, store, chatId, userId);
      return;
    }
  }

  // التعامل مع أوامر القائمة السفلية (Menu) والأزرار الثابتة
  const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();
  if (cmd === "/menu" || text === "🏠 الرئيسية" || text === "🏠 Home" || text === "الرئيسية") { store.clearState(userId); await showHome(api, store, superAdmins, chatId, from); return; }
  if (cmd === "/shop" || text === t("btn_products", "ar") || text === t("btn_products", "en") || text === "🛍️ المنتجات" || text === "🛍️ Products" || text.includes("المنتجات") || text.includes("Products")) { store.clearState(userId); await showShop(api, store, chatId); return; }
  if (cmd === "/wallet" || text === t("btn_wallet", "ar") || text === t("btn_wallet", "en") || text.includes("المحفظة") || text.includes("Wallet")) { store.clearState(userId); await showWallet(api, store, chatId, userId); return; }
  if (cmd === "/profile" || text === t("btn_account", "ar") || text === t("btn_account", "en") || text.includes("الملف الشخصي") || text.includes("حسابي")) { store.clearState(userId); await showAccount(api, store, chatId, userId, from); return; }
  if (cmd === "/support" || text === t("btn_contact_admin", "ar") || text === t("btn_contact_admin", "en") || text.includes("الدعم الفني") || text.includes("التواصل مع الأدمن")) { store.clearState(userId); await showContactAdmin(api, store, chatId); return; }
  if (cmd === "/guide" || text.includes("شرح البوت")) { store.clearState(userId); await showGuide(api, store, chatId, userId); return; }
  if (text === t("btn_language", "ar") || text === t("btn_language", "en") || text.includes("اللغة") || text.includes("Language")) { store.clearState(userId); await showLanguageMenu(api, store, chatId, userId); return; }
  if (text === t("btn_more", "ar") || text === t("btn_more", "en") || text.includes("المزيد") || text.includes("More")) { store.clearState(userId); await showMoreMenu(api, store, chatId, userId); return; }
  if (text === t("btn_orders", "ar") || text === t("btn_orders", "en") || text.includes("المشتريات") || text.includes("طلباتي")) { store.clearState(userId); await showOrders(api, store, chatId, userId); return; }
  if (text === t("btn_statement", "ar") || text === t("btn_statement", "en") || text.includes("كشف حساب")) { store.clearState(userId); await showStatement(api, store, chatId, userId); return; }
  if (text === t("btn_admin_panel", "ar") || text === t("btn_admin_panel", "en")) { store.clearState(userId); await showAdmin(api, store, superAdmins, chatId, userId); return; }
  if (text === t("btn_topup", "ar") || text === t("btn_topup", "en") || text.includes("إضافة رصيد") || text.includes("شحن الرصيد")) {
    store.clearState(userId);
    await showTopupMenu(api, store, chatId, userId);
    return;
  }
  if (text === t("btn_search", "ar") || text === t("btn_search", "en") || text.includes("البحث") || text.includes("بحث")) {
    store.setState(userId, "search_query", {});
    await api.sendMessage(chatId, "🔍 أرسل اسم الاشتراك أو المنتج الذي تبحث عنه:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (isCommand(text, "start")) {
    store.clearState(userId);
    await showHome(api, store, superAdmins, chatId, from);
    return;
  }
  if (isCommand(text, "help")) {
    store.clearState(userId);
    const helpLines = [
      "🛒 المنتجات — تصفح المتجر والمنتجات المتاحة",
      "💰 المحفظة — عرض رصيدك وآخر العمليات",
      "📦 طلباتي — سجل مشترياتك وحالة الطلبات",
      "👤 حسابي — بياناتك الشخصية",
      "💳 شحن الرصيد — اختيار وسيلة الدفع والتواصل مع الأدمن",
      "",
      "الأوامر المتاحة:",
      "/start — القائمة الرئيسية",
      "/help — هذه الرسالة",
      "/cancel — إلغاء العملية الحالية",
    ];
    await api.sendMessage(chatId, panel(`❓ المساعدة — ${brandName()}`, helpLines), {
      reply_markup: homeKeyboard(stf.isSuperAdmin || stf.isMerchant),
    });
    return;
  }
  if (isCommand(text, "cancel")) {
    store.clearState(userId);
    await api.sendMessage(chatId, "❌ تم الإلغاء.", { reply_markup: homeKeyboard(false) });
    return;
  }

  const state = pendingState;
  if (state) {
    try {
      const handled = await handleStateMessage(api, store, superAdmins, chatId, from, state, text);
      if (handled !== false) return;
    } catch (error) {
      await api.sendMessage(chatId, error.message || "⚠️ حدث خطأ ما.", { reply_markup: homeKeyboard(staffStatus(store, superAdmins, userId).isMerchant) });
      return;
    }
  }

  await showHome(api, store, superAdmins, chatId, from);
}

async function handleCallback(api, store, superAdmins, query) {
  const chatId = query.message?.chat?.id || query.from?.id;
  const messageId = query.message?.message_id;
  const from = query.from || {};
  if (!chatId || !from.id) return;
  const userId = store.ensureUser(from);
  const data = String(query.data || "");
  await api.answerCallbackQuery(query.id).catch(() => { });
  const stf = staffStatus(store, superAdmins, userId);

  const isMaint = store.getMaintenanceMode();
  if (isMaint && !stf.isSuperAdmin && !stf.isMerchant) {
    const lang = store.getUserLanguage(userId);
    await api.answerCallbackQuery(query.id, { text: t("maintenance_alert", lang), show_alert: true }).catch(() => { });
    await safeEditOrSend(api, chatId, messageId, t("maintenance_alert", lang));
    return;
  }

  if (data === "check_join") {
    const joinCheck = await checkMandatoryJoin(api, userId);
    const lang = store.getUserLanguage(userId);
    if (joinCheck.ok) {
      await api.answerCallbackQuery(query.id, { text: t("join_success", lang), show_alert: true }).catch(() => { });
      await showHome(api, store, superAdmins, chatId, from, messageId);
    } else {
      await api.answerCallbackQuery(query.id, { text: t("join_failed", lang), show_alert: true }).catch(() => { });
    }
    return;
  }

  if (data === "main:contact_admin") {
    await showContactAdmin(api, store, chatId, messageId);
    return;
  }

  if (data === "main:language") {
    await showLanguageMenu(api, store, chatId, userId, messageId);
    return;
  }

  if (data.startsWith("lang:")) {
    const targetLang = data.split(":")[1];
    store.setUserLanguage(userId, targetLang);
    await api.answerCallbackQuery(query.id, { text: t("lang_changed", targetLang), show_alert: true }).catch(() => { });
    await showHome(api, store, superAdmins, chatId, from, messageId);
    return;
  }

  if (data === "topup_select:wallet") {
    const receiver = String(process.env.MANUAL_WALLET_RECEIVER || "غير محدد").trim();
    const lang = store.getUserLanguage(userId);
    const text = panel(t("topup_wallet_btn", lang), [
      t("topup_wallet_info", lang, { receiver }),
    ]);
    const keyboard = {
      inline_keyboard: [
        [adminContactButton(t("btn_contact_admin_topup", lang))],
        [{ text: t("btn_home", lang), callback_data: "main:home" }],
      ],
    };
    await safeEditOrSend(api, chatId, messageId, text, { parse_mode: "Markdown", reply_markup: keyboard });
    return;
  }

  if (data === "topup_select:binance") {
    const receiver = String(process.env.MANUAL_BINANCE_RECEIVER || "غير محدد").trim();
    const lang = store.getUserLanguage(userId);
    const text = panel(t("topup_binance_btn", lang), [
      t("topup_binance_info", lang, { receiver }),
    ]);
    const keyboard = {
      inline_keyboard: [
        [adminContactButton(t("btn_contact_admin_topup", lang))],
        [{ text: t("btn_home", lang), callback_data: "main:home" }],
      ],
    };
    await safeEditOrSend(api, chatId, messageId, text, { parse_mode: "Markdown", reply_markup: keyboard });
    return;
  }

  if (!stf.isSuperAdmin && !stf.isMerchant) {
    const joinCheck = await checkMandatoryJoin(api, userId);
    if (!joinCheck.ok) {
      await sendMandatoryJoinPrompt(api, store, chatId, userId, messageId);
      return;
    }
  }

  if (data === "noop") return;

  if (data === "flow:cancel") {
    store.clearState(userId);
    await safeEditOrSend(api, chatId, messageId, "❌ تم الإلغاء.", { reply_markup: homeKeyboard(stf.isSuperAdmin || stf.isMerchant) });
    return;
  }

  if (data === "main:home") {
    store.clearState(userId);
    await showHome(api, store, superAdmins, chatId, from, messageId);
    return;
  }
  if (data === "main:shop") { await showShop(api, store, chatId, messageId); return; }
  if (data === "main:wallet" || data === "main:balance") { await showWallet(api, store, chatId, userId, messageId); return; }
  if (data === "main:more") { await showMoreMenu(api, store, chatId, userId, messageId); return; }
  if (data === "main:guide") { await showGuide(api, store, chatId, userId, messageId); return; }
  if (data === "main:statement") { await showStatement(api, store, chatId, userId, messageId); return; }
  if (data === "main:orders") { await showOrders(api, store, chatId, userId, messageId); return; }
  if (data === "main:account") { await showAccount(api, store, chatId, userId, from, messageId); return; }
  if (data === "main:search") {
    store.setState(userId, "search_query", {});
    await safeEditOrSend(api, chatId, messageId, "🔍 أرسل اسم الاشتراك أو المنتج الذي تبحث عنه:", {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] }
    });
    return;
  }
  if (data === "main:admin") { await showAdmin(api, store, superAdmins, chatId, userId, messageId); return; }

  if (data === "main:topup") {
    await showTopupMenu(api, store, chatId, userId, messageId);
    return;
  }

  // طرق الشحن الإلكتروني الفوري:
  if (data === "auto_topup:wallet" || data === "auto_topup:start") {
    const receiver = autoTopupReceiver();
    if (!receiver) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ خدمة الشحن عبر المحفظة غير مهيأة حالياً. يرجى التواصل مع الإدارة.", {
        reply_markup: homeKeyboard(false),
      });
      return;
    }
    store.setState(userId, "auto_topup_amount_wallet", {});
    await safeEditOrSend(api, chatId, messageId, panel("📱 شحن عبر المحفظة الإلكترونية", [
      "✏️ أرسل المبلغ الذي تريد شحنه بالجنيه المصري (مثال: 50 أو 100):",
      `📱 سيتم التحويل إلى رقم المحفظة: \`${receiver}\``,
    ]), {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
    });
    return;
  }

  if (data === "auto_topup:instapay") {
    const instapayReceiver = String(process.env.AUTO_TOPUP_WALLET_RECEIVER || process.env.AUTO_TOPUP_INSTAPAY_RECEIVER || "01000000000").trim();
    store.setState(userId, "auto_topup_amount_instapay", {});
    await safeEditOrSend(api, chatId, messageId, panel("⚡ شحن فوري عبر إنستاباي (للمحفظة)", [
      "✏️ أرسل المبلغ الذي تريد شحنه بالجنيه المصري (مثال: 50 أو 100):",
      `📱 رقم المحفظة للتحويل من إنستاباي: \`${instapayReceiver}\``,
      "ℹ️ سيتم التأكيد تلقائياً **باسم حسابك في إنستاباي** بعد التحويل.",
    ]), {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
    });
    return;
  }

  if (data === "auto_topup:binance") {
    const binanceReceiver = String(process.env.MANUAL_BINANCE_RECEIVER || "1221301796").trim();
    const rate = binancePayClient.getUsdtRate();
    const lines = [
      `🆔 معرف باينانس Binance UID للدفع: \`${binanceReceiver}\``,
      `💱 سعر احتساب 1 USDT = ${rate.toFixed(2)} EGP`,
      "",
      "📌 خطوات الشحن عبر باينانس Binance Pay:",
      `1. افتح تطبيق Binance واختر Pay ثم Send/إرسال باستخدام الـ UID: \`${binanceReceiver}\`.`,
      "2. قم بتحويل قيمة الرصيد المطلوب بـ USDT.",
      "3. بعد التحويل، **تواصل مباشرة مع الدعم الفني لإضافة الرصيد لحسابك يدوياً** أو اضغط على إرسال إثبات التحويل.",
    ];
    await safeEditOrSend(api, chatId, messageId, panel("🪙 شحن رصيد عبر Binance Pay", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [adminContactButton("📞 التواصل مع الدعم لإضافة الرصيد")],
          [{ text: "🧾 إرسال إثبات التحويل (صورة)", callback_data: "topup_select:binance" }],
          [{ text: "🔙 رجوع لطرق الشحن", callback_data: "main:topup" }],
          [{ text: "🏠 القائمة الرئيسية", callback_data: "main:home" }],
        ],
      },
    });
    return;
  }

  if (data.startsWith("auto_topup_confirm_phone:") || data.startsWith("auto_topup_confirm:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طلب الشحن غير موجود أو منتهي الصلاحية.", { reply_markup: homeKeyboard(false) });
      return;
    }
    store.setState(userId, "auto_topup_sender_phone", { topupId });
    await safeEditOrSend(api, chatId, messageId, "📱 أرسل الآن رقم الموبايل الذي حوّلت منه فقط (مثال: 01012345678):", {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
    });
    return;
  }

  if (data.startsWith("auto_topup_confirm_name:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طلب الشحن غير موجود أو منتهي الصلاحية.", { reply_markup: homeKeyboard(false) });
      return;
    }
    store.setState(userId, "auto_topup_sender_name", { topupId });
    await safeEditOrSend(api, chatId, messageId, "👤 أرسل الآن اسم حسابك المسجل في إنستاباي (ثنائي أو ثلاثي، بالعربي أو الإنجليزي):", {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
    });
    return;
  }

  if (data.startsWith("auto_topup_confirm_instapay_phone:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طلب الشحن غير موجود أو منتهي الصلاحية.", { reply_markup: homeKeyboard(false) });
      return;
    }
    store.setState(userId, "auto_topup_sender_instapay_phone", { topupId });
    await safeEditOrSend(api, chatId, messageId, "📱 أرسل الآن رقم هاتف إنستاباي الذي قمت بالتحويل منه (سواء كتبته 01xxxxxxxxx أو بكود مصر 00201xxxxxxxxx) أو كود العملية:", {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
    });
    return;
  }

  if (data.startsWith("auto_topup_retry_phone:") || data.startsWith("auto_topup_retry:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طلب الشحن غير موجود أو منتهي الصلاحية.", { reply_markup: homeKeyboard(false) });
      return;
    }
    if (!topup.sender_identifier) {
      store.setState(userId, "auto_topup_sender_phone", { topupId });
      await safeEditOrSend(api, chatId, messageId, "📱 يرجى إرسال رقم الهاتف المحول منه أولاً:", {
        reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
      });
      return;
    }

    try {
      const result = store.verifyAndClaimSmsTopup(userId, topupId, topup.sender_identifier);
      if (result.ok) {
        store.clearState(userId);
        const delivered = await deliverDirectOrderIfAny(api, store, superAdmins, userId, result.topup);
        if (delivered) return;
        const senderPhone = result.transfer?.sender_phone || topup.sender_identifier;
        const trxId = result.transfer?.trx_id ? result.transfer.trx_id.replace(/^[^_]+_/, "") : "مكتمل";
        const lines = [
          `💵 المبلغ المضاف: **${formatMoney(result.topup.amount_piasters)}**`,
          `📱 رقم المحول: ${senderPhone}`,
          `🧾 كود العملية: ${trxId}`,
          `💰 رصيدك الحالي: **${formatMoney(result.balance)}**`,
        ];
        await safeEditOrSend(api, chatId, messageId, panel("🎉 تم شحن رصيدك بنجاح!", lines), {
          reply_markup: homeKeyboard(false),
        });
        return;
      }

      await api.answerCallbackQuery(query.id, {
        text: "⏳ لم تصل رسالة التحويل بعد. انتظر ثوانٍ وجرب مرة أخرى.",
        show_alert: true,
      }).catch(() => { });
    } catch (err) {
      await api.answerCallbackQuery(query.id, {
        text: `⚠️ ${err.message}`,
        show_alert: true,
      }).catch(() => { });
    }
    return;
  }

  if (data.startsWith("auto_topup_retry_name:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طلب الشحن غير موجود أو منتهي الصلاحية.", { reply_markup: homeKeyboard(false) });
      return;
    }
    if (!topup.sender_identifier) {
      store.setState(userId, "auto_topup_sender_name", { topupId });
      await safeEditOrSend(api, chatId, messageId, "👤 يرجى إرسال اسم الراسل في إنستاباي أولاً:", {
        reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] },
      });
      return;
    }

    try {
      const result = store.verifyAndClaimInstaPayTopup(userId, topupId, topup.sender_identifier);
      if (result.ok) {
        store.clearState(userId);
        const delivered = await deliverDirectOrderIfAny(api, store, superAdmins, userId, result.topup);
        if (delivered) return;
        const senderName = result.transfer?.sender_name || topup.sender_identifier;
        const trxId = result.transfer?.trx_id ? result.transfer.trx_id.replace(/^[^_]+_/, "") : "مكتمل";
        const lines = [
          `💵 المبلغ المضاف: **${formatMoney(result.topup.amount_piasters)}**`,
          `👤 اسم المحول: ${senderName}`,
          `🧾 كود العملية / المرجع: ${trxId}`,
          `💰 رصيدك الحالي: **${formatMoney(result.balance)}**`,
        ];
        await safeEditOrSend(api, chatId, messageId, panel("🎉 تم شحن رصيدك عبر إنستاباي بنجاح!", lines), {
          reply_markup: homeKeyboard(false),
        });
        return;
      }

      await api.answerCallbackQuery(query.id, {
        text: "⏳ لم تصل رسالة إنستاباي بعد. انتظر ثوانٍ وجرب مرة أخرى.",
        show_alert: true,
      }).catch(() => { });
    } catch (err) {
      await api.answerCallbackQuery(query.id, {
        text: `⚠️ ${err.message}`,
        show_alert: true,
      }).catch(() => { });
    }
    return;
  }

  if (data.startsWith("binance_pay_check:")) {
    const topupId = Number(data.split(":")[1]);
    const topup = store.getTopup(topupId);
    if (!topup || topup.user_id !== userId) {
      await api.answerCallbackQuery(query.id, { text: "⚠️ طلب الشحن غير موجود.", show_alert: true }).catch(() => { });
      return;
    }
    if (topup.status === "succeeded") {
      await api.answerCallbackQuery(query.id, { text: "🎉 تم إضافة الرصيد لحسابك بالفعل!", show_alert: true }).catch(() => { });
      await showWallet(api, store, chatId, userId, messageId);
      return;
    }

    try {
      const queryResult = await binancePayClient.queryOrder({ merchantTradeNo: topup.provider_order_id });
      if (queryResult.isPaid) {
        const claim = store.verifyAndClaimBinanceTopup(userId, topup.id, queryResult);
        await api.answerCallbackQuery(query.id, { text: "🎉 تم التحقق وإضافة الرصيد بنجاح!", show_alert: true }).catch(() => { });
        const lines = [
          `💵 المبلغ المضاف: **${formatMoney(claim.topup.amount_piasters)}**`,
          `🪙 العملة: USDT (${queryResult.totalFee || ""})`,
          `🧾 رقم العملية: ${queryResult.transactionId || topup.provider_order_id}`,
          `💰 رصيدك الحالي: **${formatMoney(claim.balance)}**`,
        ];
        await safeEditOrSend(api, chatId, messageId, panel("🎉 تم شحن رصيدك بنجاح!", lines), {
          reply_markup: homeKeyboard(false),
        });
        return;
      }

      await api.answerCallbackQuery(query.id, {
        text: "⏳ لم يتم تسجيل الدفع في بايننس بعد. تأكد من إتمام العملية في التطبيق ثم أعد المحاولة.",
        show_alert: true,
      }).catch(() => { });
    } catch (err) {
      await api.answerCallbackQuery(query.id, {
        text: `⚠️ ${err.message}`,
        show_alert: true,
      }).catch(() => { });
    }
    return;
  }

  if (data === "admin:sms_transfers") {
    if (!stf.isSuperAdmin) return;
    const transfers = store.listRecentSmsTransfers(15);
    const lines = transfers.length ? [] : ["لا توجد رسائل تحويل مستلمة حتى الآن."];
    for (const t of transfers) {
      const statusIcon = t.status === "claimed" ? "✅ مستخدم" : "⏳ غير مستخدم";
      const userTag = t.claimed_by_user_id ? ` (العميل: ${t.claimed_by_user_id})` : "";
      lines.push(`${statusIcon} ${formatMoney(t.amount_piasters)} • من ${t.sender_phone} • كود: ${t.trx_id.replace(/^[^_]+_/, "")}${userTag}`);
    }
    await safeEditOrSend(api, chatId, messageId, panel("📱 آخر رسائل التحويلات المستلمة", lines), {
      reply_markup: adminKeyboard(true, store.getMaintenanceMode()),
    });
    return;
  }

  if (data.startsWith("manual_topup:")) {
    const paymentMethod = data.split(":")[1];
    const config = manualPaymentConfig(paymentMethod);
    if (!topupsEnabled() || !config) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ طريقة الدفع المختارة غير متاحة حالياً.", { reply_markup: homeKeyboard(false) });
      return;
    }
    store.setState(userId, "manual_topup_amount", { paymentMethod: config.method });
    await safeEditOrSend(api, chatId, messageId, `✏️ أرسل مبلغ الشحن عبر ${config.label} بـ ${currencyCode()} (مثال: 50 أو 100):`, { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("product:")) {
    const product = store.getProduct(Number(data.split(":")[1]));
    if (!product) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: homeKeyboard(false) });
      return;
    }
    const isAvailable = product.status === "active" && (product.fulfillment_type !== "ready_stock" || product.available_stock > 0);
    const effPrice = store.effectivePrice(userId, product);
    await safeEditOrSend(api, chatId, messageId, productText(store, userId, product), {
      parse_mode: "Markdown",
      reply_markup: productActions(product, isAvailable, effPrice),
    });
    return;
  }

  if (data.startsWith("buy:")) {
    const product = store.getProduct(Number(data.split(":")[1]));
    await showCheckoutMenu(api, store, chatId, userId, product, 1, messageId);
    return;
  }

  if (data.startsWith("buy_qty:")) {
    const parts = data.split(":");
    const productId = Number(parts[1]);
    const qty = Number(parts[2]) || 1;
    const product = store.getProduct(productId);
    await showCheckoutMenu(api, store, chatId, userId, product, qty, messageId);
    return;
  }

  if (data.startsWith("buy_custom:")) {
    const productId = Number(data.split(":")[1]);
    const product = store.getProduct(productId);
    if (!product || product.status !== "active") {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير متوفر حالياً.", { reply_markup: homeKeyboard(false) });
      return;
    }
    store.setState(userId, "buy_custom_qty", { productId });
    await safeEditOrSend(api, chatId, messageId, panel("✍️ إدخال كمية مخصصة", [
      `المنتج: ${product.title}`,
      "",
      "✏️ أرسل عدد القطع التي تريد شراءها بالأرقام في رسالة هنا (مثال: 3 أو 5):",
    ]), {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `buy_qty:${productId}:1` }]] }
    });
    return;
  }

  if (data.startsWith("pay_wallet:")) {
    const parts = data.split(":");
    const productId = Number(parts[1]);
    const quantity = Math.max(1, Number(parts[2]) || 1);
    const product = store.getProduct(productId);
    if (!product || product.status !== "active") {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير متاح حالياً.", { reply_markup: homeKeyboard(false) });
      return;
    }

    if (product.fulfillment_type === "assisted") {
      store.setState(userId, "assisted_input", { productId: product.id, quantity });
      const unitPrice = store.effectivePrice(userId, product);
      await safeEditOrSend(api, chatId, messageId, panel("📝 تفاصيل الطلب المتطلب", [
        `المنتج: ${product.title}`,
        `الكمية: ${quantity} قطعة`,
        `الإجمالي: ${formatMoney(unitPrice * quantity)}`,
        "",
        "📌 يرجى إرسال بياناتك أو الإيميل أو متطلباتك في رسالة واحدة هنا:",
      ]), { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `buy_qty:${productId}:${quantity}` }]] } });
      return;
    }

    const result = store.purchase(userId, product.id, { quantity });
    await handlePurchaseResult(api, store, superAdmins, chatId, userId, result);
    return;
  }

  if (data.startsWith("pay_wallet_insufficient:")) {
    const parts = data.split(":");
    const productId = Number(parts[1]);
    const quantity = Math.max(1, Number(parts[2]) || 1);
    const product = store.getProduct(productId);
    if (!product) return;
    const unitPrice = store.effectivePrice(userId, product);
    const totalPiasters = unitPrice * quantity;
    const balance = store.balance(userId);
    await safeEditOrSend(api, chatId, messageId, panel("⚠️ رصيد المحفظة غير كافٍ", [
      `المنتج: ${product.title}`,
      `الكمية: ${quantity} قطعة`,
      `المبلغ المطلوب: ${formatMoney(totalPiasters)}`,
      `رصيدك الحالي: ${formatMoney(balance)}`,
      `المبلغ الناقص: ${formatMoney(totalPiasters - balance)}`,
      "",
      "💡 يمكنك تحويل قيمة المنتج مباشرة وسيقوم البوت بتسليمه لك فوراً:",
    ]), {
      reply_markup: {
        inline_keyboard: [
          [{ text: `💸 تحويل قيمة المنتج مباشرة ╏ ${formatMoney(totalPiasters)}`, callback_data: `pay_direct:${productId}:${quantity}` }],
          [{ text: "⚡ شحن رصيد المحفظة", callback_data: "main:topup" }],
          [{ text: "🔙 عودة لتفاصيل الطلب", callback_data: `buy_qty:${productId}:${quantity}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("pay_direct:")) {
    const parts = data.split(":");
    const productId = Number(parts[1]);
    const quantity = Math.max(1, Number(parts[2]) || 1);
    const product = store.getProduct(productId);
    if (!product) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: homeKeyboard(false) });
      return;
    }
    await showDirectPaymentMenu(api, store, chatId, userId, product, quantity, messageId);
    return;
  }

  if (data.startsWith("direct_pay:wallet:")) {
    const parts = data.split(":");
    const productId = Number(parts[2]);
    const quantity = Math.max(1, Number(parts[3]) || 1);
    const product = store.getProduct(productId);
    if (!product) return;
    const unitPrice = store.effectivePrice(userId, product);
    const totalPiasters = unitPrice * quantity;
    const receiver = autoTopupReceiver();
    const meta = { directOrder: { productId: product.id, quantity } };
    const topup = store.createAutoTopup(userId, totalPiasters, "wallet", receiver, "", JSON.stringify(meta));

    if (topup.autoClaimed) {
      const purchaseRes = store.purchase(userId, product.id, { quantity });
      await handlePurchaseResult(api, store, superAdmins, chatId, userId, purchaseRes);
      return;
    }

    store.setState(userId, "direct_order_phone", { topupId: topup.id, productId: product.id, quantity });
    const lines = [
      `📦 **الطلب:** ${product.title} (عدد ${quantity} قطعة)`,
      `💵 **المبلغ المطلوب تحويله بالظبط:** \`${formatMoney(totalPiasters)}\``,
      `📱 **رقم المحفظة للتحويل:** \`${receiver}\``,
      "",
      "📌 خطوات إتمام التحويل:",
      `1. قم بتحويل مبلغ **${formatMoney(totalPiasters)}** إلى رقم المحفظة أعلاه.`,
      "2. أرسل الآن في رسالة هنا **رقم الموبايل الذي حوّلت منه فقط** (مثال: `01012345678`) لتسليم طلبك فوراً:",
    ];
    await safeEditOrSend(api, chatId, messageId, panel("📱 التحويل عبر محفظة كاش", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "❌ إلغاء", callback_data: `buy_qty:${product.id}:${quantity}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("direct_pay:instapay:")) {
    const parts = data.split(":");
    const productId = Number(parts[2]);
    const quantity = Math.max(1, Number(parts[3]) || 1);
    const product = store.getProduct(productId);
    if (!product) return;
    const unitPrice = store.effectivePrice(userId, product);
    const totalPiasters = unitPrice * quantity;
    const receiver = String(process.env.AUTO_TOPUP_WALLET_RECEIVER || process.env.AUTO_TOPUP_INSTAPAY_RECEIVER || "01000000000").trim();
    const meta = { directOrder: { productId: product.id, quantity } };
    const topup = store.createAutoTopup(userId, totalPiasters, "instapay", receiver, "", JSON.stringify(meta));

    store.setState(userId, "direct_order_instapay_name", { topupId: topup.id, productId: product.id, quantity });
    const lines = [
      `📦 **الطلب:** ${product.title} (عدد ${quantity} قطعة)`,
      `💵 **المبلغ المطلوب تحويله بالظبط:** \`${formatMoney(totalPiasters)}\``,
      `📱 **رقم المحفظة للتحويل من إنستاباي:** \`${receiver}\``,
      "",
      "📌 خطوات إتمام التحويل والتأكيد بالاسم:",
      `1. افتح تطبيق إنستاباي وحوّل مبلغ **${formatMoney(totalPiasters)}** إلى رقم المحفظة \`${receiver}\`.`,
      "2. أرسل الآن في رسالة هنا **اسم حسابك المسجل في إنستاباي** (ثنائي أو ثلاثي) لتأكيد الدفع وتسليم طلبك فوراً:",
    ];
    await safeEditOrSend(api, chatId, messageId, panel("⚡ تحويل فوري عبر InstaPay (للمحفظة)", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "❌ إلغاء", callback_data: `buy_qty:${product.id}:${quantity}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("direct_pay:binance:")) {
    const parts = data.split(":");
    const productId = Number(parts[2]);
    const quantity = Math.max(1, Number(parts[3]) || 1);
    const product = store.getProduct(productId);
    if (!product) return;
    const unitPrice = store.effectivePrice(userId, product);
    const totalPiasters = unitPrice * quantity;
    const binanceReceiver = String(process.env.MANUAL_BINANCE_RECEIVER || "1221301796").trim();
    const rate = binancePayClient.getUsdtRate();
    const totalEgp = totalPiasters / 100;
    const usdtAmount = (totalEgp / rate).toFixed(2);
    const lines = [
      `📦 **الطلب:** ${product.title} (عدد ${quantity} قطعة)`,
      `💰 **القيمة بالجنيه:** ${formatMoney(totalPiasters)}`,
      `🆔 **معرف باينانس Binance UID للدفع:** \`${binanceReceiver}\``,
      `💱 **المعادل بـ USDT التقريبي:** **${usdtAmount} USDT** (سعر الصرف: 1 USDT = ${rate.toFixed(2)} EGP)`,
      "",
      "📌 بعد التحويل، يرجى التواصل مباشرة مع الدعم الفني لتأكيد التحويل وتسليم طلبك فوراً:",
    ];
    await safeEditOrSend(api, chatId, messageId, panel("🪙 تحويل مباشر عبر Binance Pay", lines), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [adminContactButton("📞 التواصل مع الدعم لتأكيد الطلب")],
          [{ text: "🔙 عودة", callback_data: `pay_direct:${product.id}:${quantity}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("confirm_buy:")) {
    const product = store.getProduct(Number(data.split(":")[1]));
    if (!product) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: homeKeyboard(false) });
      return;
    }
    const result = store.purchase(userId, product.id, { quantity: 1 });
    await handlePurchaseResult(api, store, superAdmins, chatId, userId, result);
    return;
  }

  if (!stf.isSuperAdmin && !stf.isMerchant) return;

  if (data === "merchant:create_product") {
    store.setState(userId, "merchant_product_title", {});
    await safeEditOrSend(api, chatId, messageId, "📦 أرسل اسم وتنوان المنتج الجديد:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }
  if (data.startsWith("merchant:wizard_type:")) {
    const state = store.getState(userId);
    if (!state || state.state !== "merchant_product_type") {
      await safeEditOrSend(api, chatId, messageId, "⚠️ انتهت جلسة إنشاء المنتج.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    const type = data.split(":")[2];
    const product = store.createProduct(userId, { ...state.data, fulfillmentType: type });
    store.clearState(userId);
    if (type === "ready_stock") {
      store.setState(userId, "merchant_stock", { productId: product.id });
      await safeEditOrSend(api, chatId, messageId, panel("🎉 تم إنشاء المنتج بنجاح!", [
        `المنتج: #${product.id} ${product.title}`,
        "",
        "🔑 أرسل الأكواد أو الحسابات الخاصة بالمنتج الآن (كل عنصر في سطر):",
      ]), { reply_markup: { inline_keyboard: [[{ text: "⏩ تخطي الآن", callback_data: "flow:cancel" }]] } });
      return;
    }
    await safeEditOrSend(api, chatId, messageId, panel("🎉 تم إنشاء المنتج بنجاح!", [`المنتج: #${product.id} ${product.title}`]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    return;
  }

  if (data === "merchant:products") {
    const products = stf.isSuperAdmin ? store.listProducts() : store.listMerchantProducts(userId);
    const rows = products.map((product) => [{ text: `#${product.id} ${product.title} • ${product.status === "active" ? "🟢 نشط" : "🔴 موقوف"}`, callback_data: `merchant:product:${product.id}` }]);
    rows.push([{ text: "➕ إضافة منتج جديد", callback_data: "merchant:create_product" }]);
    rows.push([{ text: "👈 عودة للإدارة", callback_data: "main:admin" }]);
    await safeEditOrSend(api, chatId, messageId, panel("📦 قائمة جميع منتجاتك", products.length ? [`إجمالي المنتجات: ${products.length}`] : ["لا توجد منتجات مسجلة بعد."]), { reply_markup: { inline_keyboard: rows } });
    return;
  }

  if (data.startsWith("merchant:product:")) {
    const product = store.getProduct(Number(data.split(":")[2]));
    if (!product || (product.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    const discActive = store.isDiscountActive(product);
    await safeEditOrSend(api, chatId, messageId, panel("📦 تفاصيل المنتج والإدارة", [
      `المنتج: #${product.id} ${product.title}`,
      `التصنيف: ${product.category || "عام"}`,
      `الحالة: ${product.status === "active" ? "🟢 نشط (معروض)" : "🔴 موقوف"}`,
      `نوع التسليم: ${product.fulfillment_type === "ready_stock" ? "⚡ فوري" : "🛠️ بمساعدة"}`,
      `السعر الأصلي: ${formatMoney(product.price_piasters)}`,
      discActive ? `🔥 خصم مؤقت: ${formatMoney(product.discount_price_piasters)} (ينتهي: ${formatDateTime(product.discount_ends_at)})` : "",
      product.fulfillment_type === "ready_stock" ? `المخزون المتاح: ${product.available_stock || 0} قطعة` : "",
    ]), { reply_markup: merchantProductKeyboard(product, discActive) });
    return;
  }

  if (data.startsWith("merchant:add_stock:")) {
    store.setState(userId, "merchant_stock", { productId: Number(data.split(":")[2]) });
    await safeEditOrSend(api, chatId, messageId, "🔑 أرسل عناصر المخزون الآن (كل كود/حساب في سطر منفصل):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("merchant:view_stock:")) {
    const parts = data.split(":");
    const productId = Number(parts[2]);
    const page = Math.max(0, Number(parts[3] || 0));
    const pageSize = 5;
    let stockData;
    try {
      stockData = store.listAvailableStock(userId, productId, { limit: pageSize, offset: page * pageSize });
    } catch (err) {
      await safeEditOrSend(api, chatId, messageId, `⚠️ ${err.message}`, { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    const { product, total, items } = stockData;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const lines = [
      `المنتج: #${product.id} ${product.title}`,
      `إجمالي المخزون المتاح: ${total} قطعة`,
      `الصفحة: ${Math.min(page + 1, totalPages)} / ${totalPages}`,
      "",
    ];
    const rows = [];
    if (!items.length) {
      lines.push("لا توجد قطع مخزون متاحة حالياً.");
    } else {
      for (const item of items) {
        const preview = String(item.payload || "").replace(/\r?\n/g, " | ").slice(0, 60);
        lines.push(`• #${item.id}: ${preview}`);
        rows.push([{ text: `🗑️ حذف القطعة #${item.id}`, callback_data: `merchant:del_stock:${product.id}:${item.id}:${page}` }]);
      }
    }
    const navRow = [];
    if (page > 0) navRow.push({ text: "◀️ السابق", callback_data: `merchant:view_stock:${product.id}:${page - 1}` });
    if ((page + 1) * pageSize < total) navRow.push({ text: "التالي ▶️", callback_data: `merchant:view_stock:${product.id}:${page + 1}` });
    if (navRow.length) rows.push(navRow);
    if (total > 0) {
      rows.push([{ text: "🗑️ مسح كل المخزون المتاح", callback_data: `merchant:clear_stock_confirm:${product.id}` }]);
    }
    rows.push([{ text: "➕ إضافة مخزون", callback_data: `merchant:add_stock:${product.id}` }]);
    rows.push([{ text: "👈 عودة للمنتج", callback_data: `merchant:product:${product.id}` }]);
    await safeEditOrSend(api, chatId, messageId, panel("👁️ عرض وإدارة المخزون", lines), { reply_markup: { inline_keyboard: rows } });
    return;
  }

  if (data.startsWith("merchant:del_stock:")) {
    const parts = data.split(":");
    const productId = Number(parts[2]);
    const stockItemId = Number(parts[3]);
    const page = Math.max(0, Number(parts[4] || 0));
    let delRes;
    try {
      delRes = store.deleteStockItem(userId, productId, stockItemId);
    } catch (err) {
      await safeEditOrSend(api, chatId, messageId, `⚠️ ${err.message}`, { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    const pageSize = 5;
    const stockData = store.listAvailableStock(userId, productId, { limit: pageSize, offset: page * pageSize });
    const safePage = stockData.items.length === 0 && page > 0 ? page - 1 : page;
    const refresh = safePage !== page
      ? store.listAvailableStock(userId, productId, { limit: pageSize, offset: safePage * pageSize })
      : stockData;
    const { product, total, items } = refresh;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const lines = [
      delRes.deleted ? `✅ تم حذف القطعة #${stockItemId} بنجاح.` : `⚠️ القطعة #${stockItemId} غير موجودة أو تم بيعها بالفعل.`,
      "",
      `المنتج: #${product.id} ${product.title}`,
      `المخزون المتاح الآن: ${total} قطعة`,
      `الصفحة: ${Math.min(safePage + 1, totalPages)} / ${totalPages}`,
      "",
    ];
    const rows = [];
    if (!items.length) {
      lines.push("لا توجد قطع مخزون متاحة حالياً.");
    } else {
      for (const item of items) {
        const preview = String(item.payload || "").replace(/\r?\n/g, " | ").slice(0, 60);
        lines.push(`• #${item.id}: ${preview}`);
        rows.push([{ text: `🗑️ حذف القطعة #${item.id}`, callback_data: `merchant:del_stock:${product.id}:${item.id}:${safePage}` }]);
      }
    }
    const navRow = [];
    if (safePage > 0) navRow.push({ text: "◀️ السابق", callback_data: `merchant:view_stock:${product.id}:${safePage - 1}` });
    if ((safePage + 1) * pageSize < total) navRow.push({ text: "التالي ▶️", callback_data: `merchant:view_stock:${product.id}:${safePage + 1}` });
    if (navRow.length) rows.push(navRow);
    if (total > 0) {
      rows.push([{ text: "🗑️ مسح كل المخزون المتاح", callback_data: `merchant:clear_stock_confirm:${product.id}` }]);
    }
    rows.push([{ text: "➕ إضافة مخزون", callback_data: `merchant:add_stock:${product.id}` }]);
    rows.push([{ text: "👈 عودة للمنتج", callback_data: `merchant:product:${product.id}` }]);
    await safeEditOrSend(api, chatId, messageId, panel("👁️ عرض وإدارة المخزون", lines), { reply_markup: { inline_keyboard: rows } });
    return;
  }

  if (data.startsWith("merchant:clear_stock_confirm:")) {
    const productId = Number(data.split(":")[2]);
    const product = store.getProduct(productId);
    if (!product || (product.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    await safeEditOrSend(api, chatId, messageId, panel("⚠️ تأكيد مسح كل المخزون", [
      `المنتج: #${product.id} ${product.title}`,
      `عدد القطع المتاحة التي سيتم حذفها: ${product.available_stock || 0} قطعة`,
      "",
      "هل أنت متأكد من حذف كل المخزون المتاح لهذا المنتج؟ لا يمكن التراجع عن هذا الإجراء.",
    ]), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🗑️ نعم، احذف كل المخزون", callback_data: `merchant:clear_stock:${productId}` }],
          [{ text: "❌ لا، رجوع", callback_data: `merchant:product:${productId}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("merchant:clear_stock:")) {
    const productId = Number(data.split(":")[2]);
    const count = store.clearAvailableStock(userId, productId);
    await safeEditOrSend(api, chatId, messageId, panel("🗑️ تم مسح المخزون", [`عدد العناصر المزالة: ${count} قطعة`]), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "👈 عودة للمنتج", callback_data: `merchant:product:${productId}` }],
          [{ text: "🏠 لوحة الإدارة", callback_data: "main:admin" }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("merchant:toggle:")) {
    const product = store.getProduct(Number(data.split(":")[2]));
    if (!product || (product.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    const next = product.status === "active" ? "paused" : "active";
    store.setProductStatus(userId, product.id, next);
    await safeEditOrSend(api, chatId, messageId, panel("🔄 تم تغيير حالة المنتج", [`المنتج الآن: ${next === "active" ? "🟢 نشط ومعروض" : "🔴 موقوف"}`]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    return;
  }

  if (data.startsWith("merchant:delete:")) {
    const productId = Number(data.split(":")[2]);
    const product = store.getProduct(productId);
    if (!product || (product.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    await safeEditOrSend(api, chatId, messageId, panel("⚠️ تأكيد حذف / أرشفة المنتج", [
      `المنتج: #${product.id} ${product.title}`,
      `السعر: ${formatMoney(product.price_piasters)}`,
      "",
      "اختر الإجراء المطلوب:",
      "• **أرشفة:** إخفاء المنتج من المتجر مع الاحتفاظ بكل الطلبات.",
      "• **حذف نهائي:** يحذف المنتج ومخزونه نهائياً (إذا لم توجد عليه طلبات سابقة).",
    ]), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🗑️ حذف نهائي", callback_data: `merchant:confirm_hard_delete:${productId}` }],
          [{ text: "📦 أرشفة فقط", callback_data: `merchant:confirm_delete:${productId}` }],
          [{ text: "❌ لا، رجوع", callback_data: `merchant:product:${productId}` }],
        ]
      }
    });
    return;
  }

  if (data.startsWith("merchant:confirm_delete:")) {
    const productId = Number(data.split(":")[2]);
    const product = store.deleteProduct(userId, productId);
    await safeEditOrSend(api, chatId, messageId, panel("📦 تم أرشفة المنتج", [`المنتج #${product.id} لم يعد معروضاً للبيع، مع الاحتفاظ بالطلبات والسجل.`]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    return;
  }

  if (data.startsWith("merchant:confirm_hard_delete:")) {
    const productId = Number(data.split(":")[2]);
    const res = store.hardDeleteProduct(userId, productId);
    if (res.deleted) {
      await safeEditOrSend(api, chatId, messageId, panel("🗑️ تم حذف المنتج نهائياً", [`تم حذف المنتج #${res.deletedId} (${res.title}) ومخزونه المتاح بنجاح.`]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    } else {
      await safeEditOrSend(api, chatId, messageId, panel("📦 تم أرشفة المنتج بدلاً من حذفه", [`المنتج #${res.product.id} مرتبط بطلبات سابقة، لذا تم إخفاؤه من المتجر لحفظ سجل الطلبات.`]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    }
    return;
  }

  if (data.startsWith("merchant:edit_title:")) {
    const productId = Number(data.split(":")[2]);
    store.setState(userId, "merchant_edit_title", { productId });
    await safeEditOrSend(api, chatId, messageId, "✏️ أرسل الاسم الجديد للمنتج:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("merchant:edit_desc:")) {
    const productId = Number(data.split(":")[2]);
    store.setState(userId, "merchant_edit_desc", { productId });
    await safeEditOrSend(api, chatId, messageId, "📝 أرسل الوصف والمميزات الجديدة للمنتج:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("merchant:edit_category:")) {
    const productId = Number(data.split(":")[2]);
    store.setState(userId, "merchant_edit_category", { productId });
    await safeEditOrSend(api, chatId, messageId, "🏷️ أرسل التصنيف الجديد للمنتج (مثال: AI Tools / Design):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("merchant:set_discount:")) {
    const productId = Number(data.split(":")[2]);
    const product = store.getProduct(productId);
    if (!product || (product.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ المنتج غير موجود.", { reply_markup: adminKeyboard(stf.isSuperAdmin) });
      return;
    }
    store.setState(userId, "merchant_set_discount", { productId });
    await safeEditOrSend(api, chatId, messageId, panel("🔥 عمل خصم مؤقت على المنتج", [
      `المنتج: #${product.id} ${product.title}`,
      `السعر الحالي: ${formatMoney(product.price_piasters)}`,
      "",
      "أرسل **السعر بعد الخصم** ثم **عدد الساعات** مفصولين بمسافة:",
      "مثال: `80 24` (يعني 80 جنيه لمدة 24 ساعة)",
      "مثال: `75 48` (يعني 75 جنيه لمدة يومين)",
    ]), { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("merchant:clear_discount:")) {
    const productId = Number(data.split(":")[2]);
    const product = store.clearProductDiscount(userId, productId);
    await safeEditOrSend(api, chatId, messageId, panel("✅ تم إلغاء الخصم المؤقت", [
      `المنتج: #${product.id} ${product.title}`,
      `عاد السعر إلى: ${formatMoney(product.price_piasters)}`,
    ]), { reply_markup: merchantProductKeyboard(product, false) });
    return;
  }

  if (data.startsWith("merchant:edit_price:")) {
    const productId = Number(data.split(":")[2]);
    store.setState(userId, "merchant_edit_price", { productId });
    await safeEditOrSend(api, chatId, messageId, "✏️ أرسل السعر الجديد بـ EGP (مثال: 75):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "merchant:orders") {
    const orders = stf.isSuperAdmin
      ? (store.listAllOrders({ status: "awaiting_delivery", limit: 20 }).orders || [])
      : store.listMerchantOrders(userId, { status: "awaiting_delivery", limit: 20 });
    const rows = orders.map((order) => {
      const qty = Math.max(1, Number(order.quantity || 1));
      const qtyLabel = qty > 1 ? ` ×${qty}` : "";
      const customer = store.getUser(order.user_id);
      const clientLabel = customer ? displayName(customer) : String(order.user_id);
      return [{
        text: `⏳ #${order.id} • ${order.product_title || `#${order.product_id}`}${qtyLabel} • ${clientLabel} • ${formatMoney(order.total_piasters)}`,
        callback_data: `merchant:order:${order.id}`,
      }];
    });
    rows.push([{ text: "🔄 تحديث القائمة", callback_data: "merchant:orders" }]);
    rows.push([{ text: "👈 عودة للإدارة", callback_data: "main:admin" }]);
    await safeEditOrSend(
      api,
      chatId,
      messageId,
      panel(
        "⏳ الطلبات المعلقة التي تنتظر التسليم",
        orders.length
          ? [`عدد الطلبات المنتظرة: ${orders.length}`, "اضغط على أي طلب لعرض كل التفاصيل وفتح شات العميل مباشرة."]
          : ["لا توجد طلبات معلقة حالياً."]
      ),
      { reply_markup: { inline_keyboard: rows } }
    );
    return;
  }

  if (data.startsWith("merchant:order:")) {
    const orderId = Number(data.split(":")[2]);
    const rawOrder = store.getOrder(orderId);
    if (!rawOrder || (rawOrder.merchant_id !== userId && !stf.isSuperAdmin)) {
      await safeEditOrSend(api, chatId, messageId, "⚠️ الطلب غير موجود أو ليس لك صلاحية عليه.", { reply_markup: { inline_keyboard: [[{ text: "👈 عودة للطلبات المعلقة", callback_data: "merchant:orders" }]] } });
      return;
    }
    const order = store.enrichOrder(rawOrder);
    const clientName = order.customer ? displayName(order.customer) : String(order.user_id);
    const qty = Math.max(1, Number(order.quantity || 1));
    const unitPrice = Number(order.unit_price_piasters || order.total_piasters);
    const statusBadge = order.status === "completed" ? "🟢 مكتمل بنجاح" : order.status === "awaiting_delivery" ? "⏳ في انتظار التسليم" : order.status === "cancelled" ? "❌ ملغي ومسترجع" : order.status;
    const lines = [
      `🧾 رقم الطلب: #${order.id}`,
      `🔖 مرجع الأوردر: ${order.order_ref}`,
      `📦 المنتج: ${order.product_title || `#${order.product_id}`}`,
      `🔢 الكمية: ${qty}`,
      qty > 1 ? `💵 سعر القطعة: ${formatMoney(unitPrice)}` : "",
      `💰 السعر الإجمالي: ${formatMoney(order.total_piasters)}`,
      `📌 الحالة: ${statusBadge}`,
      `📅 التاريخ: ${formatDateTime(order.created_at)}`,
      "",
      "👤 بيانات العميل:",
      `• الاسم: ${clientName}`,
      `• معرف التليجرام: ${order.user_id}`,
      order.customer?.username ? `• اليوزر: @${order.customer.username}` : "",
    ];
    if (order.user_input_text) {
      lines.push("");
      lines.push("📝 بيانات وملاحظات العميل:");
      lines.push(order.user_input_text);
    }
    if (order.delivery_text) {
      lines.push("");
      lines.push("🔑 ما تم تسليمه للعميل:");
      lines.push(order.delivery_text);
    }
    const rows = [
      [customerChatButton(order.customer, order.user_id, "💬 فتح شات العميل لإرسال المنتج")],
    ];
    if (order.status === "awaiting_delivery") {
      const actionRow = [{ text: "📤 تسليم الطلب عبر البوت", callback_data: `merchant:deliver:${order.id}` }];
      if (stf.isSuperAdmin) {
        actionRow.push({ text: "❌ إلغاء واسترجاع الرصيد", callback_data: `admin:refund_confirm:${order.id}` });
      }
      rows.push(actionRow);
    }
    rows.push([{ text: "👈 عودة للطلبات المعلقة", callback_data: "merchant:orders" }]);
    await safeEditOrSend(api, chatId, messageId, panel(`🧾 تفاصيل الطلب المعلق #${order.id}`, lines), { reply_markup: { inline_keyboard: rows } });
    return;
  }

  if (data.startsWith("merchant:deliver:")) {
    const orderId = Number(data.split(":")[2]);
    store.setState(userId, "merchant_delivery", { orderId });
    await safeEditOrSend(api, chatId, messageId, `📤 أرسل كود/بيانات التسليم للطلب #${orderId}:`, { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "merchant:reports") {
    const stats = store.merchantStats(userId);
    await safeEditOrSend(api, chatId, messageId, panel("📊 تقرير أرباحك ومبيعاتك", [
      `📦 المنتجات: ${stats.product_count || 0}`,
      `🛍️ إجمالي الطلبات: ${stats.order_count || 0}`,
      `⏳ المعلقة: ${stats.pending_delivery || 0}`,
      `💵 إجمالي الأرباح: ${formatMoney(stats.gross_piasters || 0)}`,
    ]), { reply_markup: adminKeyboard(stf.isSuperAdmin) });
    return;
  }

  if (!stf.isSuperAdmin) return;

  if (data === "admin:add_merchant") {
    store.setState(userId, "admin_add_merchant", {});
    await safeEditOrSend(api, chatId, messageId, "👤 أرسل رقم ID التاجر واسمه (مثال: 123456789 أحمد التاجر):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:add_admin") {
    store.setState(userId, "admin_add_admin", {});
    await safeEditOrSend(api, chatId, messageId, "🛡️ أرسل رقم ID الأدمن واسمه (مثال: 123456789 أحمد الأدمن):", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:remove_merchant") {
    store.setState(userId, "admin_remove_merchant", {});
    await safeEditOrSend(api, chatId, messageId, "➖ أرسل رقم ID أو اسم المستخدم للتاجر الذي تريد إيقافه. سيتم إيقاف منتجاته النشطة مع حفظ جميع السجلات.", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:remove_admin") {
    store.setState(userId, "admin_remove_admin", {});
    await safeEditOrSend(api, chatId, messageId, "⛔ أرسل رقم ID أو اسم المستخدم للأدمن الذي تريد إيقافه. لا يمكن إزالة آخر أدمن نشط.", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data.startsWith("admin:approve_manual_topup:")) {
    const topupId = Number(data.split(":")[2]);
    const result = store.approveManualTopup(userId, topupId);
    if (!result.alreadyApproved) {
      let orderData = null;
      try {
        if (result.topup.reviewer_note && result.topup.reviewer_note.startsWith("{")) {
          orderData = JSON.parse(result.topup.reviewer_note);
        }
      } catch { }

      if (orderData && orderData.forOrder) {
        const purchaseResult = store.purchase(result.topup.user_id, orderData.productId, { quantity: orderData.quantity });
        if (purchaseResult.ok) {
          if (purchaseResult.order.fulfillment_type === "ready_stock") {
            await api.sendMessage(result.topup.user_id, panel("🎉 تم اعتماد تحويلك وتسليم طلبك بنجاح!", [
              `رقم الطلب: #${purchaseResult.order.id}`,
              `📦 المنتج: ${purchaseResult.product.title}`,
              `🔢 الكمية: ${purchaseResult.order.quantity} قطعة`,
              `💰 الإجمالي: ${formatMoney(purchaseResult.order.total_piasters)}`,
              `💰 رصيدك المتبقي: ${formatMoney(purchaseResult.balance)}`,
              "",
              "🔑 وبيانات المنتج/الكود الخاص بك:",
              purchaseResult.deliveryText,
            ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
          } else {
            await notifyStaffAboutAssistedOrder(api, store, superAdmins, purchaseResult);
            await api.sendMessage(result.topup.user_id, panel("🎉 تم اعتماد تحويلك واستلام طلبك!", [
              `رقم الطلب: #${purchaseResult.order.id}`,
              `📦 المنتج: ${purchaseResult.product.title}`,
              `🔢 الكمية: ${purchaseResult.order.quantity} قطعة`,
              "سيقوم الفريق بتجهيز وتسليم المنتج لك في أقرب وقت.",
            ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
          }
        }
      } else {
        await api.sendMessage(result.topup.user_id, panel("🎉 تم اعتماد شحن الرصيد", [
          `رقم الطلب: #${result.topup.id}`,
          `المبلغ المضاف: ${formatMoney(result.topup.amount_piasters)}`,
          `رصيدك الحالي: ${formatMoney(result.balance)}`,
        ]), { reply_markup: homeKeyboard(false) }).catch(() => { });
      }
    }
    await safeEditOrSend(api, chatId, messageId, panel("✅ تم اعتماد الطلب بنجاح", [
      `رقم الطلب: #${result.topup.id}`,
      `العميل: ${result.topup.user_id}`,
      `الرصيد بعد الإضافة: ${formatMoney(result.balance)}`,
      result.alreadyApproved ? "تم اعتماده مسبقاً؛ لم تتم إضافة الرصيد مرة أخرى." : "تم الاعتماد والتسليم بنجاح.",
    ]), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (data.startsWith("admin:reject_manual_topup:")) {
    const topupId = Number(data.split(":")[2]);
    const topup = store.getManualTopup(topupId);
    if (!topup || topup.status !== "proof_submitted") throw new Error("إثبات الشحن غير متاح للمراجعة.");
    store.setState(userId, "admin_reject_manual_topup", { topupId: topup.id });
    await safeEditOrSend(api, chatId, messageId, `❌ أرسل سبب رفض إثبات الشحن للطلب #${topup.id}:`, { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:credit") {
    store.setState(userId, "admin_credit", {});
    await safeEditOrSend(api, chatId, messageId, "💵 أرسل: IDالمستخدم المبلغ ملاحظة\nمثال: `123456789 100 شحن يدوي`", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:zero") {
    store.setState(userId, "admin_zero", {});
    await safeEditOrSend(api, chatId, messageId, "🔄 أرسل ID المستخدم لتصفير رصيده:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:custom_price") {
    store.setState(userId, "admin_custom_price", {});
    await safeEditOrSend(api, chatId, messageId, "🏷️ أرسل: IDالمستخدم رقم\_المنتج السعر\_الجديد ملاحظة\nمثال: `123456789 1 30 خصم خاص`", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:broadcast") {
    store.setState(userId, "admin_broadcast", {});
    await safeEditOrSend(api, chatId, messageId, "📢 أرسل النص أو الرسالة التي ترغب في تعميمها وإرسالها لجميع أعضاء البوت:", { reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "flow:cancel" }]] } });
    return;
  }

  if (data === "admin:toggle_maintenance") {
    const current = store.getMaintenanceMode();
    const next = !current;
    store.setMaintenanceMode(next);
    const stats = store.merchantStats(userId);
    await safeEditOrSend(api, chatId, messageId, panel("⚙️ لوحة الإدارة والتحكم", [
      `📦 عدد منتجاتك: ${stats.product_count || 0}`,
      `🛍️ إجمالي الطلبات: ${stats.order_count || 0}`,
      `⏳ طلبات قيد التسليم: ${stats.pending_delivery || 0}`,
      `💵 إجمالي الإيرادات: ${formatMoney(stats.gross_piasters || 0)}`,
      next ? "⚠️ تم تفعيل وضع الصيانة! (البوت متوقف حالياً للمستخدمين)" : "🟢 تم إيقاف وضع الصيانة! (البوت يعمل الآن للجميع)",
    ]), { reply_markup: adminKeyboard(stf.isSuperAdmin, next) });
    return;
  }

  if (data === "admin:members" || data.startsWith("admin:members:") || data === "admin:customers" || data.startsWith("admin:customers:")) {
    const parts = data.split(":");
    const page = Number(parts[2] || 0);
    const search = parts[3] ? decodeURIComponent(parts[3]) : "";
    await showAdminCustomers(api, store, chatId, messageId, page, search);
    return;
  }

  if (data.startsWith("admin:customer_view:")) {
    const targetUserId = data.split(":")[2];
    await showAdminCustomerView(api, store, chatId, targetUserId, messageId);
    return;
  }

  if (data === "admin:search_customer") {
    store.setState(userId, "admin_search_customer", {});
    await safeEditOrSend(api, chatId, messageId, "🔍 **البحث في سجل العملاء:**\n\nأرسل معرف العميل (Telegram ID) أو يوزر حسابه (@username) أو اسمه:", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "admin:customers:0" }]] },
    });
    return;
  }

  if (data.startsWith("admin:credit_to:")) {
    const targetId = data.split(":")[2];
    const user = store.getUser(targetId);
    store.setState(userId, "admin_credit_direct", { targetId });
    await safeEditOrSend(api, chatId, messageId, `💵 أرسل المبلغ والملاحظة لشحن رصيد العميل **${user ? displayName(user) : targetId}** (مثال: \`50 شحن\` أو \`100\`):`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `admin:customer_view:${targetId}` }]] },
    });
    return;
  }

  if (data.startsWith("admin:zero_confirm:")) {
    const targetId = data.split(":")[2];
    const user = store.getUser(targetId);
    const balance = store.balance(targetId);
    await safeEditOrSend(api, chatId, messageId, panel("⚠️ تأكيد تصفير الرصيد", [
      `هل أنت متأكد من تصفير رصيد العميل:`,
      `👤 **${user ? displayName(user) : targetId}** (ID: \`${targetId}\`)`,
      `💰 الرصيد الحالي: **${formatMoney(balance)}**`,
      "",
      "⚠️ هذا الإجراء سيقوم بخصم كامل الرصيد المتبقي وتسجيل قيد تصفير في سجل الحساب.",
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "✅ نعم، تصفير الرصيد الآن", callback_data: `admin:zero_do:${targetId}` }],
          [{ text: "❌ إلغاء وعودة لملف العميل", callback_data: `admin:customer_view:${targetId}` }],
        ],
      },
    });
    return;
  }

  if (data.startsWith("admin:zero_do:")) {
    const targetId = data.split(":")[2];
    store.adminZeroBalance(userId, targetId);
    await safeEditOrSend(api, chatId, messageId, panel("✅ تم تصفير الرصيد بنجاح", [
      `تم تصفير رصيد المستخدم \`${targetId}\` بنجاح وأصبح رصيده: 0 ${currencyCode()}`,
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "👤 عودة لملف العميل", callback_data: `admin:customer_view:${targetId}` }],
          [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
        ],
      },
    });
    return;
  }

  if (data.startsWith("admin:custom_price_to:")) {
    const targetId = data.split(":")[2];
    const user = store.getUser(targetId);
    store.setState(userId, "admin_custom_price_direct", { targetId });
    await safeEditOrSend(api, chatId, messageId, `🏷️ أرسل: \`رقم_المنتج السعر_الجديد ملاحظة\` لتحديد سعر خاص للعميل **${user ? displayName(user) : targetId}**:\nمثال: \`1 35 سعر الجملة\``, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `admin:customer_view:${targetId}` }]] },
    });
    return;
  }

  if (data.startsWith("admin:msg_user:")) {
    const targetId = data.split(":")[2];
    const user = store.getUser(targetId);
    store.setState(userId, "admin_msg_user_direct", { targetId });
    await safeEditOrSend(api, chatId, messageId, `💬 أرسل نص الرسالة التي تريد إرسالها للعميل **${user ? displayName(user) : targetId}**:`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `admin:customer_view:${targetId}` }]] },
    });
    return;
  }

  if (data.startsWith("admin:user_orders:")) {
    const parts = data.split(":");
    const targetId = parts[2];
    const page = Number(parts[3] || 0);
    await showAdminCustomerOrders(api, store, chatId, targetId, messageId, page);
    return;
  }

  if (data === "admin:orders" || data.startsWith("admin:orders:")) {
    const parts = data.split(":");
    const filter = parts[2] || "all";
    const page = Number(parts[3] || 0);
    await showAdminOrders(api, store, chatId, messageId, filter, page);
    return;
  }

  if (data.startsWith("admin:order_view:")) {
    const orderId = Number(data.split(":")[2]);
    await showAdminOrderView(api, store, chatId, orderId, messageId);
    return;
  }

  if (data === "admin:search_order") {
    store.setState(userId, "admin_search_order", {});
    await safeEditOrSend(api, chatId, messageId, "🔍 **البحث في سجل الطلبات:**\n\nأرسل رقم الطلب (مثال: `12` أو `#12`) أو كود مرجع الطلب (مثال: `ORD-...`):", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: "admin:orders:all:0" }]] },
    });
    return;
  }

  if (data.startsWith("admin:refund_confirm:")) {
    const orderId = Number(data.split(":")[2]);
    const order = store.getOrder(orderId);
    if (!order) throw new Error("الطلب غير موجود.");
    await safeEditOrSend(api, chatId, messageId, panel("⚠️ تأكيد إلغاء واسترجاع الطلب", [
      `هل أنت متأكد من إلغاء الطلب **#${order.id}** (${order.product_title})؟`,
      `💵 سيتم استرجاع مبلغ **${formatMoney(order.total_piasters)}** لمحفظة العميل \`${order.user_id}\` فوراً.`,
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "✅ نعم، إلغاء واسترجاع الرصيد", callback_data: `admin:refund_do:${order.id}` }],
          [{ text: "❌ تراجع وعودة للطلب", callback_data: `admin:order_view:${order.id}` }],
        ],
      },
    });
    return;
  }

  if (data.startsWith("admin:refund_do:")) {
    const orderId = Number(data.split(":")[2]);
    const result = store.adminRefundOrder(userId, orderId);
    await api.sendMessage(result.order.user_id, panel("💰 تم استرجاع رصيد الطلب", [
      `تم إلغاء الطلب #${result.order.id} (${result.order.product_title}) بواسطة الإدارة.`,
      `💵 تم إعادة مبلغ **${formatMoney(result.order.total_piasters)}** إلى محفظتك بنجاح.`,
      `💰 رصيدك الحالي: **${formatMoney(result.newBalance)}**`,
    ]), { parse_mode: "Markdown", reply_markup: homeKeyboard(false) }).catch(() => { });

    await safeEditOrSend(api, chatId, messageId, panel("✅ تم إلغاء الطلب واسترجاع الرصيد", [
      `الطلب: #${result.order.id}`,
      `العميل: \`${result.order.user_id}\``,
      `المبلغ المسترجع: ${formatMoney(result.order.total_piasters)}`,
      `رصيد العميل بعد الاسترجاع: ${formatMoney(result.newBalance)}`,
    ]), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔍 عرض تفاصيل الطلب", callback_data: `admin:order_view:${result.order.id}` }],
          [{ text: "🔙 عودة لسجل الطلبات", callback_data: "admin:orders:all:0" }],
          [{ text: "👈 لوحة الإدارة", callback_data: "main:admin" }],
        ],
      },
    });
    return;
  }

  if (data.startsWith("admin:deliver_order:")) {
    const orderId = Number(data.split(":")[2]);
    store.setState(userId, "admin_deliver_order", { orderId });
    await safeEditOrSend(api, chatId, messageId, `📤 أرسل كود أو بيانات التسليم للطلب #${orderId} ليتم إرسالها فوراً للعميل كمكتمل:`, {
      reply_markup: { inline_keyboard: [[{ text: "❌ إلغاء", callback_data: `admin:order_view:${orderId}` }]] },
    });
    return;
  }

  if (data === "admin:merchants") {
    const merchants = store.listMerchants();
    const lines = merchants.length ? [] : ["لا يوجد تجار مسجلون."];
    for (const merchant of merchants) {
      lines.push(`👤 ${merchant.display_name || merchant.telegram_id} • ${merchant.status === "active" ? "🟢 نشط" : "🔴 موقوف"} • منتجات: ${merchant.product_count || 0}`);
    }
    await safeEditOrSend(api, chatId, messageId, panel("👥 قائمة التجار", lines), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (data === "admin:admins") {
    const admins = store.listSuperAdmins();
    const lines = admins.length ? [] : ["لا يوجد أدمنز مسجلون."];
    for (const admin of admins) {
      lines.push(`🛡️ ${admin.display_name || admin.telegram_id} • ${admin.status === "active" ? "🟢 نشط" : "🔴 موقوف"} • ${admin.telegram_id}`);
    }
    await safeEditOrSend(api, chatId, messageId, panel("🛡️ قائمة الأدمنز", lines), { reply_markup: adminKeyboard(true) });
    return;
  }

  if (data === "admin:report") {
    const stats = store.platformStats();
    await safeEditOrSend(api, chatId, messageId, panel("🌐 تقرير المنصة الشامل والأداء المالي", [
      `👥 **إجمالي الأعضاء:** ${stats.users} عضو`,
      `👤 **التجار النشطين:** ${stats.merchants} تاجر`,
      `📦 **المنتجات المعروضة:** ${stats.products} منتج`,
      `🛍️ **إجمالي الطلبات:** ${stats.orders} طلب`,
      `⏳ **طلبات قيد التسليم:** ${stats.pending} طلب`,
      `✅ **الطلبات المكتملة:** ${stats.completed || 0} طلب`,
      "────────────────────────",
      `💵 **إجمالي المبيعات (Gross):** ${formatMoney(stats.gross)}`,
      `📥 **إجمالي المبالغ المشحونة (Deposits):** ${formatMoney(stats.totalRecharged)}`,
      `💰 **إجمالي الأرصدة في محافظ العملاء:** ${formatMoney(stats.totalUserBalances)}`,
    ]), {
      parse_mode: "Markdown",
      reply_markup: adminKeyboard(true, store.getMaintenanceMode())
    });
    return;
  }
}

function queueKey(update) {
  return String(update.message?.chat?.id || update.callback_query?.message?.chat?.id || update.callback_query?.from?.id || "global");
}

const queues = new Map();

function enqueueUpdate(update, task) {
  const key = queueKey(update);
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(task, task).finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  queues.set(key, next);
  return next;
}

async function poll(api, store, superAdmins) {
  let offset = 0;
  let running = true;
  const timeout = Number(process.env.TELEGRAM_POLL_TIMEOUT || 25);
  log.info("bot", `${brandName()} polling started.`);

  // Register Telegram Bot Menu commands automatically
  await api.request("setMyCommands", {
    commands: [
      { command: "start", description: "🚀 ابدأ البوت" },
      { command: "menu", description: "🏠 القائمة الرئيسية" },
      { command: "shop", description: "🛒 المنتجات" },
      { command: "profile", description: "👤 حسابي" },
      { command: "wallet", description: "💼 المحفظة" },
      { command: "support", description: "🆘 الدعم" },
    ],
  }).catch(() => {});

  const shutdown = (signal) => {
    log.info("bot", `Received ${signal}, shutting down gracefully...`);
    running = false;
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  while (running) {
    try {
      const updates = await api.getUpdates(offset, timeout);
      const pending = [];
      for (const update of updates) {
        offset = update.update_id + 1;
        pending.push(enqueueUpdate(update, async () => {
          const uid = update.message?.from?.id || update.callback_query?.from?.id;
          try {
            if (update.message) await handleMessage(api, store, superAdmins, update.message);
            if (update.callback_query) await handleCallback(api, store, superAdmins, update.callback_query);
          } catch (error) {
            const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id || update.callback_query?.from?.id;
            log.error("bot", error.message, { userId: uid });
            if (chatId) await api.sendMessage(chatId, error.message || "⚠️ حدث خطأ ما.").catch(() => { });
          }
        }));
      }
      await Promise.allSettled(pending);
    } catch (error) {
      if (!running) break;
      log.error("poll", error.message);
      await sleep(2000);
    }
  }
  await Promise.allSettled([...queues.values()]);
  log.info("bot", `${brandName()} stopped.`);
}

module.exports = {
  handleCallback,
  handleMessage,
  poll,
};
