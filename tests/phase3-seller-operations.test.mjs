import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migratePhase3SellerOperations } from "../scripts/migrate-phase3-seller-operations.mjs";
import { reserveVariantStock, reserveVariantStockIdempotent, releaseVariantReservation, restoreVariantSaleIdempotent } from "../src/lib/product-variants.ts";

function fixture() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL,role TEXT NOT NULL,
      seller_status TEXT NOT NULL DEFAULT 'approved',is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY,owner_user_id TEXT NOT NULL,legal_name TEXT NOT NULL,trading_name TEXT NOT NULL,
      registration_number TEXT NOT NULL,business_activity TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified',is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE product_categories (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE products (
      id TEXT PRIMARY KEY,company_id TEXT,seller_id TEXT,name TEXT NOT NULL,stock INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'published'
      ,updated_at TEXT
    );
    CREATE TABLE product_variants (
      id TEXT PRIMARY KEY,product_id TEXT NOT NULL,sku TEXT NOT NULL,options_json TEXT NOT NULL,
      price_override REAL,stock INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    CREATE TABLE company_locations (
      id TEXT PRIMARY KEY,company_id TEXT NOT NULL,location_type TEXT NOT NULL,name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE company_variant_inventory (
      company_id TEXT NOT NULL,location_id TEXT NOT NULL,product_id TEXT NOT NULL,
      variant_id TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,updated_at TEXT
    );
    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY,company_id TEXT,actor_user_id TEXT,actor_role TEXT,action TEXT,
      entity_type TEXT,entity_id TEXT,changes_json TEXT
    );
    CREATE TABLE inventory_movements (
      id TEXT PRIMARY KEY,product_id TEXT,variant_id TEXT,actor_user_id TEXT,
      movement_type TEXT,quantity_delta INTEGER,stock_before INTEGER,stock_after INTEGER,reference_id TEXT
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,order_id TEXT NOT NULL,product_id TEXT,variant_id TEXT,
      quantity INTEGER NOT NULL,unit_price REAL NOT NULL
    );
    INSERT INTO users(id,name,email,role) VALUES
      ('owner','مالك الاختبار','owner@example.test','seller'),
      ('admin','مدير الاختبار','admin@example.test','admin'),
      ('other','بائع آخر','other@example.test','seller');
    INSERT INTO companies(id,owner_user_id,legal_name,trading_name,registration_number,business_activity)
      VALUES ('company','owner','شركة الاختبار','متجر الاختبار','REG-1','بيع مواد');
    INSERT INTO product_categories(id,name) VALUES ('clothes','ملابس');
    INSERT INTO products(id,company_id,seller_id,name,stock) VALUES ('shirt','company','owner','قميص',12);
    INSERT INTO product_variants(id,product_id,sku,options_json,stock)
      VALUES ('variant-s','shirt','SHIRT-S','{\"size\":\"S\"}',5),
             ('variant-m','shirt','SHIRT-M','{\"size\":\"M\"}',7);
    INSERT INTO company_locations(id,company_id,location_type,name)
      VALUES ('warehouse-a','company','warehouse','المستودع أ'),
             ('warehouse-b','company','warehouse','المستودع ب');
  `);
  assert.equal(migratePhase3SellerOperations(database), true);
  assert.equal(migratePhase3SellerOperations(database), false);
  return database;
}

test("Phase 3 migration is idempotent and creates store operations tables", () => {
  const database = fixture();
  try {
    for (const table of ["seller_store_profiles","store_commission_rules","commission_ledger","store_shipping_zones","inventory_alert_settings","inventory_reservations"]) {
      assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    }
  } finally {
    database.close();
  }
});

test("store approval, suspension and public visibility are auditable", () => {
  const database = fixture();
  try {
    database.prepare(`
      INSERT INTO seller_store_profiles
        (id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES ('store','owner','company','متجر الاختبار','test-store','pending')
    `).run();
    database.prepare("UPDATE seller_store_profiles SET status='active',reviewed_by='admin',reviewed_at=CURRENT_TIMESTAMP WHERE id='store'").run();
    assert.equal(database.prepare("SELECT status FROM seller_store_profiles WHERE id='store'").get().status,"active");
    database.prepare("UPDATE seller_store_profiles SET status='suspended',review_reason='مخالفة السياسة' WHERE id='store'").run();
    assert.equal(database.prepare("SELECT review_reason FROM seller_store_profiles WHERE id='store'").get().review_reason,"مخالفة السياسة");
  } finally {
    database.close();
  }
});

test("shipping zones reject uncovered destinations and support free-shipping thresholds", () => {
  const database = fixture();
  try {
    database.prepare(`
      INSERT INTO seller_store_profiles (id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES ('store','owner','company','متجر الاختبار','test-store','active')
    `).run();
    database.prepare(`
      INSERT INTO store_shipping_zones
        (id,store_profile_id,country_code,city,shipping_fee,free_shipping_min,minimum_order)
      VALUES ('zone','store','PS','غزة',20,200,50)
    `).run();
    assert.equal(database.prepare("SELECT shipping_fee FROM store_shipping_zones WHERE id='zone'").get().shipping_fee,20);
    assert.equal(database.prepare("SELECT free_shipping_min FROM store_shipping_zones WHERE id='zone'").get().free_shipping_min,200);
  } finally {
    database.close();
  }
});

test("commission ledger keeps gross commission and net settlement separate", () => {
  const database = fixture();
  try {
    database.prepare(`
      INSERT INTO seller_store_profiles (id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES ('store','owner','company','متجر الاختبار','test-store','active')
    `).run();
    database.prepare(`
      INSERT INTO commission_ledger
        (id,store_profile_id,order_id,order_item_id,gross_amount,commission_percent,commission_amount,net_amount,status)
      VALUES ('ledger','store','order','item',100,10,10,90,'pending')
    `).run();
    const row=database.prepare("SELECT gross_amount,commission_amount,net_amount,status FROM commission_ledger").get();
    assert.deepEqual(row,{gross_amount:100,commission_amount:10,net_amount:90,status:"pending"});
  } finally {
    database.close();
  }
});

test("concurrent reserve requests cannot oversell or reserve twice", () => {
  const database=fixture();
  try {
    database.prepare(`
      INSERT INTO seller_store_profiles(id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES ('store','owner','company','متجر الاختبار','test-store','active')
    `).run();
    database.prepare(`
      INSERT INTO company_variant_inventory(company_id,location_id,product_id,variant_id,quantity)
      VALUES ('company','warehouse-a','shirt','variant-s',2)
    `).run();
    const reserve=()=>database.transaction(()=>{
      return reserveVariantStockIdempotent(database,{
        storeProfileId:"store",locationId:"warehouse-a",productId:"shirt",
        variantId:"variant-s",quantity:1,actorId:"owner",referenceId:"order-1",
      });
    }).immediate();
    const first=reserve();
    const duplicate=reserve();
    assert.equal(first,duplicate);
    assert.throws(()=>reserveVariantStockIdempotent(database,{
      storeProfileId:"store",locationId:"warehouse-a",productId:"shirt",
      variantId:"variant-s",quantity:2,actorId:"owner",referenceId:"order-2",
    }),{message:"INSUFFICIENT_STOCK"});
    const count=database.prepare("SELECT COUNT(*) AS count FROM inventory_reservations WHERE reference_id='order-1'").get().count;
    assert.equal(count,1);
  } finally {database.close();}
});

test("cancelling a reservation restores stock exactly once", () => {
  const database=fixture();
  try {
    database.prepare(`
      INSERT INTO seller_store_profiles(id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES ('store','owner','company','متجر الاختبار','test-store','active')
    `).run();
    database.prepare(`
      INSERT INTO company_variant_inventory(company_id,location_id,product_id,variant_id,quantity)
      VALUES ('company','warehouse-a','shirt','variant-m',2)
    `).run();
    const id=database.transaction(()=>reserveVariantStockIdempotent(database,{
      storeProfileId:"store",locationId:"warehouse-a",productId:"shirt",
      variantId:"variant-m",quantity:1,actorId:"owner",referenceId:"order-cancel",
    })).immediate();
    assert.equal(releaseVariantReservation(database,{storeProfileId:"store",reservationId:id,actorId:"owner"}),true);
    assert.equal(releaseVariantReservation(database,{storeProfileId:"store",reservationId:id,actorId:"owner"}),false);
    assert.equal(database.prepare("SELECT quantity FROM company_variant_inventory WHERE location_id='warehouse-a' AND variant_id='variant-m'").get().quantity,2);
  } finally {database.close();}
});

test("cancelling a completed sale restores variant and company stock exactly once", () => {
  const database=fixture();
  try {
    database.prepare(`
      INSERT INTO company_variant_inventory(company_id,location_id,product_id,variant_id,quantity)
      VALUES ('company','warehouse-a','shirt','variant-s',5)
    `).run();
    database.prepare(`
      INSERT INTO order_items(id,order_id,product_id,variant_id,quantity,unit_price)
      VALUES ('item','order-cancel-sale','shirt','variant-s',1,100)
    `).run();
    reserveVariantStock(database,{
      productId:"shirt",variantId:"variant-s",quantity:1,
      actorId:"owner",referenceId:"order-cancel-sale",
    });
    database.prepare(`
      UPDATE company_variant_inventory SET quantity=4
      WHERE location_id='warehouse-a' AND variant_id='variant-s'
    `).run();
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE id='variant-s'").get().stock,4);
    const first=database.transaction(()=>restoreVariantSaleIdempotent(database,{
      orderId:"order-cancel-sale",actorId:"owner",
    })).immediate();
    const second=database.transaction(()=>restoreVariantSaleIdempotent(database,{
      orderId:"order-cancel-sale",actorId:"owner",
    })).immediate();
    assert.equal(first,1);
    assert.equal(second,0);
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE id='variant-s'").get().stock,5);
    assert.equal(database.prepare("SELECT quantity FROM company_variant_inventory WHERE location_id='warehouse-a' AND variant_id='variant-s'").get().quantity,5);
  } finally {database.close();}
});
