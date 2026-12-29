"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStoreDatabase } = require("../src/StoreDatabase");
const { StoreService } = require("../src/StoreService");
const { SecretBox } = require("../src/SecretBox");

function fixture() {
  const dbPath = path.join(__dirname, `test_disc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.db`);
  const secretBox = new SecretBox("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  const db = openStoreDatabase(dbPath);
  const store = new StoreService({ db, secretBox });
  const cleanup = () => {
    try { db.close(); } catch {}
    try { fs.unlinkSync(dbPath); } catch {}
  };
  return { store, cleanup };
}

test("Admin can edit product title, category, description, and price", () => {
  const { store, cleanup } = fixture();
  try {
    store.ensureSuperAdmin("100", { displayName: "Admin" });
    store.ensureUser({ id: "200", first_name: "Customer" });
    const product = store.createProduct("100", {
      title: "Old Title",
      category: "OldCat",
      description: "Old desc",
      pricePiasters: 10000,
      fulfillmentType: "ready_stock",
    });

    assert.throws(() => store.updateProductDetails("200", product.id, { title: "Hacked" }));

    const updated = store.updateProductDetails("100", product.id, {
      title: "CapCut 1M (FW)",
      category: "Design",
      description: "• بدون علامة مائية\n• تصدير بجودة عالية",
      pricePiasters: 12000,
    });
    assert.equal(updated.title, "CapCut 1M (FW)");
    assert.equal(updated.category, "Design");
    assert.match(updated.description, /بدون علامة مائية/);
    assert.equal(updated.price_piasters, 12000);
  } finally {
    cleanup();
  }
});

test("Timed product discount applies automatically, expires cleanly, and can be cleared", () => {
  const { store, cleanup } = fixture();
  try {
    store.ensureSuperAdmin("100", { displayName: "Admin" });
    store.ensureUser({ id: "200", first_name: "Buyer" });
    const product = store.createProduct("100", {
      title: "ChatGPT Plus",
      pricePiasters: 10000,
      fulfillmentType: "ready_stock",
    });
    store.addStock("100", product.id, ["ACC-1", "ACC-2"]);

    // Invalid discount >= original price must fail
    assert.throws(() => store.setProductDiscount("100", product.id, 10000, 24));
    assert.throws(() => store.setProductDiscount("100", product.id, 15000, 24));

    // Set 80 EGP discount for 24 hours
    const discounted = store.setProductDiscount("100", product.id, 8000, 24);
    assert.equal(store.isDiscountActive(discounted), true);
    assert.equal(store.effectivePrice("200", discounted), 8000);

    // Buyer pays discounted price (80 EGP)
    store.adminCreditUser("100", "200", 8000);
    const buy = store.purchase("200", product.id, { quantity: 1 });
    assert.equal(buy.ok, true);
    assert.equal(buy.order.total_piasters, 8000);
    assert.equal(store.balance("200"), 0);
    assert.equal(store.getWeeklySoldCount(product.id), 1);

    // Expire discount manually in DB -> effectivePrice automatically reverts to 100 EGP
    const pastIso = new Date(Date.now() - 60 * 1000).toISOString();
    store.db.prepare("UPDATE products SET discount_ends_at = ? WHERE id = ?").run(pastIso, product.id);
    const expired = store.getProduct(product.id);
    assert.equal(store.isDiscountActive(expired), false);
    assert.equal(store.effectivePrice("200", expired), 10000);

    // Re-apply then clear
    const again = store.setProductDiscount("100", product.id, 7500, 12);
    assert.equal(store.isDiscountActive(again), true);
    const cleared = store.clearProductDiscount("100", product.id);
    assert.equal(store.isDiscountActive(cleared), false);
    assert.equal(store.effectivePrice("200", cleared), 10000);
  } finally {
    cleanup();
  }
});

test("hardDeleteProduct removes product without orders and archives product with orders", () => {
  const { store, cleanup } = fixture();
  try {
    store.ensureSuperAdmin("100", { displayName: "Admin" });
    store.ensureUser({ id: "200", first_name: "Buyer" });

    // Product A has no orders -> hard delete works
    const pA = store.createProduct("100", {
      title: "Temp Product",
      pricePiasters: 5000,
      fulfillmentType: "ready_stock",
    });
    store.addStock("100", pA.id, ["TEMP-1"]);
    const resA = store.hardDeleteProduct("100", pA.id);
    assert.equal(resA.deleted, true);
    assert.equal(store.getProduct(pA.id), null);

    // Product B has an order -> safely archived instead of deleted
    const pB = store.createProduct("100", {
      title: "Ordered Product",
      pricePiasters: 5000,
      fulfillmentType: "ready_stock",
    });
    store.addStock("100", pB.id, ["ORD-1"]);
    store.adminCreditUser("100", "200", 5000);
    assert.equal(store.purchase("200", pB.id, { quantity: 1 }).ok, true);

    const resB = store.hardDeleteProduct("100", pB.id);
    assert.equal(resB.deleted, false);
    assert.equal(resB.archived, true);
    assert.equal(store.getProduct(pB.id).status, "archived");
    assert.equal(store.listProducts().some((p) => p.id === pB.id), false);
    assert.equal(store.listMerchantProducts("100").some((p) => p.id === pB.id), false);
  } finally {
    cleanup();
  }
});
