import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function loadApp(config = {}) {
  const app = {
    URL,
    TextDecoder,
    window: { POINTSIM_CONFIG: config },
    localStorage: { getItem: () => null },
    document: {
      getElementById: () => ({ style: {}, addEventListener() {} }),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
  runInNewContext(script + "\n;globalThis.__state = state", app);
  return app;
}

function openInputApp(saved) {
  let stored = saved == null ? null : JSON.stringify(saved);
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        style: {},
        dataset: {},
        listeners: {},
        value: "",
        checked: false,
        hidden: false,
        innerHTML: "",
        textContent: "",
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        focus() {},
        matches() { return false; },
        contains() { return false; },
        querySelector() { return null; },
      });
    }
    return elements.get(id);
  };
  const app = runInNewContext(script + "\n;({ state, calc, inclOf, itemProductKey, itemHtml, applyItem, shopUpRateOf })", {
    URL,
    TextDecoder,
    window: {},
    localStorage: {
      getItem: () => stored,
      setItem: (key, value) => { stored = value; },
    },
    requestAnimationFrame: fn => fn(),
    document: {
      activeElement: null,
      getElementById: element,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  });
  return { app, elements, element, saved: () => JSON.parse(stored) };
}

const inputIds = { url: "u", price: "p", pointsUsed: "used", shopUp: "x", tax: "t", shop: "s" };

function itemInput(element, it, key, type = "text") {
  const el = element(`${inputIds[key]}-${it.id}`);
  el.dataset.k = key;
  el.type = type;
  const row = {
    dataset: { id: it.id },
    querySelector: selector => {
      const k = selector.match(/data-k="([^"]+)"/)?.[1];
      return k && inputIds[k] ? element(`${inputIds[k]}-${it.id}`) : null;
    },
  };
  el.closest = selector => selector === ".item" ? row : null;
  return el;
}

function pageHtml() {
  return `<html><body><script type="application/json" id="item-page-app-data">${JSON.stringify({
    shop: { shopName: "米の店" },
    api: { data: { itemInfoSku: {
      title: "生活応援米 5kg 10kg",
      payment: { taxIncluded: true, taxRate: 0.08 },
      sku: [
        { variantId: "sku-5", selectorValues: ["５kg"], taxIncludedPrice: 2280, hidden: false, shipping: { postageIncluded: true } },
        { variantId: "sku-10", selectorValues: ["１０kg"], taxIncludedPrice: 3880, hidden: false, shipping: { postageIncluded: false } },
        { variantId: "sku-hidden", selectorValues: ["非公開"], taxIncludedPrice: 1, hidden: true, shipping: { postageIncluded: true } },
      ],
      purchaseInfo: { sku: [
        { variantId: "sku-5", newPurchaseSku: { quantity: 10 } },
        { variantId: "sku-10", newPurchaseSku: { quantity: 0 } },
      ] },
    } } },
  })}</script></body></html>`;
}

const hit = {
  itemUrl: "https://item.rakuten.co.jp/example/12345/",
  itemName: "生活応援米",
  itemPrice: 2280,
  itemCode: "example:12345",
  taxFlag: 0,
  pointRate: 1,
  availability: 1,
  postageFlag: 0,
  shopCode: "example",
  shopName: "例のショップ",
};

test("商品URLのvariantIdを商品種別として解析する", () => {
  const app = loadApp();
  assert.equal(app.parseUrl("https://item.rakuten.co.jp/example/12345/?variantId=sku-10").variantId, "sku-10");
  assert.equal(app.parseUrl("https://item.rakuten.co.jp/example/12345/").variantId, undefined);
});

test("商品ページに埋め込まれたSKU情報から選択した種類の税込価格を取り出す", () => {
  const app = loadApp();
  const variant = app.extractSkuVariant(pageHtml(), "sku-10");
  assert.equal(variant.price, 3880);
  assert.equal(variant.label, "１０kg");
  assert.equal(variant.taxRate, 0.08);
  assert.equal(variant.availability, 0);
  assert.equal(variant.postageFlag, 1);
  assert.equal(app.extractSkuVariant(pageHtml(), "sku-hidden"), null);
});

test("variantId付きURLではAPIの最小価格ではなく商品ページのSKU価格を使う", async () => {
  const app = loadApp({ itemPageProxy: "https://proxy.example/fetch?url={url}" });
  app.callApi = async params => {
    assert.deepEqual({ ...params }, { itemCode: "example:12345" });
    return { Items: [{ ...hit }] };
  };
  const bytes = new TextEncoder().encode(pageHtml());
  let requested = "";
  app.fetch = async url => {
    requested = url;
    return {
      ok: true,
      headers: { get: () => "text/html; charset=utf-8" },
      arrayBuffer: async () => bytes.buffer,
    };
  };

  const result = await app.lookup(app.parseUrl("https://item.rakuten.co.jp/example/12345/?variantId=sku-10"));
  assert.match(requested, /variantId%3Dsku-10/);
  assert.equal(result.itemPrice, 3880);
  assert.equal(result.taxFlag, 0);
  assert.equal(result.variantLabel, "１０kg");
  assert.equal(result.variantTaxRate, 0.08);
  assert.equal(result.availability, 0);
  assert.equal(result.postageFlag, 1);

  const it = { price: "", pointsUsed: 0, tax: 10 };
  app.applyItem(it, result);
  assert.equal(it.price, 3880);
  assert.equal(it.tax, 8);
  assert.equal(new URL(it.itemUrl).searchParams.get("variantId"), "sku-10");
  assert.equal(it.status, "ok");
});

test("プロキシ未設定ではSKU価格を最小価格で誤上書きせず、手入力を促す", async () => {
  const app = loadApp();
  app.callApi = async () => ({ Items: [{ ...hit }] });
  const result = await app.lookup(app.parseUrl("https://item.rakuten.co.jp/example/12345/?variantId=sku-10"));
  assert.equal(result.variantPriceMissing, "no_proxy");

  const it = { price: 777, pointsUsed: 0, tax: 10 };
  app.applyItem(it, result);
  assert.equal(it.price, 777);
  assert.equal(it.status, "err");
  assert.match(it.errMsg, /itemPageProxy/);
  assert.match(it.errMsg, /価格を手で入力/);
});

test("商品検索APIが失敗しても商品ページから取れたSKU価格は反映する", async () => {
  const app = loadApp({ itemPageProxy: "https://proxy.example/fetch?url={url}" });
  app.callApi = async () => {
    const e = new Error("lookup failed");
    e.code = "lookup_failed";
    throw e;
  };
  const bytes = new TextEncoder().encode(pageHtml());
  app.fetch = async () => ({
    ok: true,
    headers: { get: () => "text/html; charset=utf-8" },
    arrayBuffer: async () => bytes.buffer,
  });

  const inputUrl = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const result = await app.lookup(app.parseUrl(inputUrl));
  assert.equal(result.itemPrice, 3880);
  assert.equal(result.itemName, "生活応援米 5kg 10kg");
  assert.equal(result.shopName, "米の店");
  assert.equal(result.lookupMissing, "lookup_failed");

  const it = { url: inputUrl, price: "", qty: 1, tax: 10, pointsUsed: 0, shopUp: 7, shopUpSource: "auto" };
  app.applyItem(it, result);
  assert.equal(it.price, 3880);
  assert.equal(app.shopUpRateOf(it), 0);
  assert.equal(it.status, "err");
  assert.match(it.errMsg, /ショップUP/);
  assert.equal(app.inclOf(it), 3880);
});

test("種類が変わったときは変更前の価格を集計せず、同じ種類の手入力価格は保つ", () => {
  const app = loadApp();
  const url5 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-5";
  const url10 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const missing = { ...hit, variantId: "sku-10", variantPriceMissing: "no_proxy" };

  const it = {
    url: url5,
    price: 2280,
    qty: 1,
    tax: 10,
    pointsUsed: 0,
    priceKey: app.itemProductKey({ url: url5 }),
    priceSource: "auto",
  };
  it.url = url10;
  assert.equal(app.inclOf(it), 0);
  app.applyItem(it, missing);
  assert.equal(it.price, 2280);
  assert.equal(app.inclOf(it), 0);

  const manual = {
    url: url10,
    price: 2500,
    qty: 1,
    tax: 10,
    pointsUsed: 0,
    priceKey: app.itemProductKey({ url: url10 }),
    priceSource: "manual",
  };
  app.applyItem(manual, missing);
  assert.equal(app.inclOf(manual), 2500);

  const legacy = { url: url10, price: 2280, qty: 1, tax: 10, pointsUsed: 0 };
  app.applyItem(legacy, missing);
  assert.equal(app.inclOf(legacy), 0);
});

test("自動取得した税率は種類指定のない商品で既定に戻し、手動税率は自動上書きしない", () => {
  const app = loadApp();
  const normalUrl = "https://item.rakuten.co.jp/example/12345/";
  const auto = { url: normalUrl, price: "", qty: 1, tax: 8, taxSource: "auto", pointsUsed: 0 };
  app.applyItem(auto, { ...hit, itemPrice: 2000, taxFlag: 1 });
  assert.equal(auto.tax, 10);
  assert.equal(auto.taxSource, "");
  assert.equal(auto.price, 2200);

  const manual = {
    url: "https://item.rakuten.co.jp/example/12345/?variantId=sku-10",
    price: "",
    qty: 1,
    tax: 10,
    taxSource: "manual",
    pointsUsed: 0,
  };
  app.applyItem(manual, { ...hit, itemPrice: 3880, taxFlag: 0, variantId: "sku-10", variantTaxRate: 0.08 });
  assert.equal(manual.tax, 10);
});

test("保存済みの価格は読み込み時に現在の商品へ結び付け、種類変更後は外す", () => {
  const url5 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-5";
  const url10 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const saved = { items: [{ url: url5, price: 2280, qty: 1, tax: 10, pointsUsed: 0 }] };
  const app = runInNewContext(script + "\n;({ state, inclOf, itemProductKey })", {
    URL,
    window: {},
    localStorage: { getItem: () => JSON.stringify(saved) },
    document: {
      getElementById: () => ({ style: {}, addEventListener() {} }),
      querySelectorAll: () => [],
    },
  });
  const it = app.state.items[0];
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 2280);
  it.url = url10;
  assert.equal(app.inclOf(it), 0);
});

test("価格未確認のまま開き直してもクーポンと利用ポイントを保持する", () => {
  const url10 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const saved = {
    items: [{
      url: url10,
      shop: "example",
      price: 2280,
      qty: 1,
      tax: 10,
      pointsUsed: 500,
      coupon: 300,
      couponType: "yen",
      priceKey: "example/12345#sku-5",
    }],
    shopCoupons: { example: { coupon: 200, couponType: "yen" } },
  };
  const app = runInNewContext(script + "\n;({ state, calc, itemProductKey })", {
    URL,
    window: {},
    localStorage: { getItem: () => JSON.stringify(saved) },
    document: {
      getElementById: () => ({ style: {}, addEventListener() {} }),
      querySelectorAll: () => [],
    },
  });
  const it = app.state.items[0];
  assert.equal(it.coupon, 300);
  assert.equal(it.pointsUsed, 500);
  assert.equal(app.state.shopCoupons.example.coupon, 200);
  const unconfirmed = app.calc(app.state);
  assert.equal(unconfirmed.cartIncl, 0);
  assert.equal(unconfirmed.coupon, 0);
  assert.equal(unconfirmed.used, 0);

  it.price = 3880;
  it.priceKey = app.itemProductKey(it);
  it.priceSource = "manual";
  const confirmed = app.calc(app.state);
  assert.equal(confirmed.cartIncl, 3880);
  assert.equal(confirmed.coupon, 500);
  assert.equal(confirmed.used, 500);
});

test("SKU価格だけ取れたときは取得元不明の倍率を使わず手動倍率は残す", () => {
  const app = loadApp();
  const oldUrl = "https://item.rakuten.co.jp/shop-a/old-item/";
  const url = "https://item.rakuten.co.jp/shop-b/12345/?variantId=sku-10";
  const key = app.itemProductKey({ url });
  const result = {
    itemName: "SKU商品",
    itemUrl: url,
    shopCode: "shop-b",
    itemPrice: 3880,
    taxFlag: 0,
    variantId: "sku-10",
    variantTaxRate: 0.08,
    productKey: key,
    lookupMissing: "not_found",
  };
  const oldKey = app.itemProductKey({ url: oldUrl });

  const unknown = { url, price: "", qty: 1, tax: 10, pointsUsed: 0, shopUp: 7, shopUpKey: oldKey };
  app.applyItem(unknown, result);
  assert.equal(unknown.shopUp, 7);
  assert.equal(app.shopUpRateOf(unknown), 0);

  const manual = { url, price: "", qty: 1, tax: 10, pointsUsed: 0, shopUp: 7, shopUpSource: "manual" };
  app.applyItem(manual, { ...result });
  assert.equal(manual.shopUp, 7);
  assert.equal(app.shopUpRateOf(manual), 7);

  const sameProductAuto = { url, price: "", qty: 1, tax: 10, pointsUsed: 0, shopUp: 7, shopUpSource: "auto", shopUpKey: key };
  app.applyItem(sameProductAuto, { ...result });
  assert.equal(sameProductAuto.shopUp, 7);
  assert.equal(app.shopUpRateOf(sameProductAuto), 7);

  const oldProductAuto = { url, price: 3880, qty: 1, tax: 10, pointsUsed: 0, shopUp: 7, shopUpSource: "auto", shopUpKey: oldKey };
  assert.equal(app.shopUpRateOf(oldProductAuto), 0);
});

test("取得中に種類を変えると変更前の結果を反映せず利用ポイントを保つ", async () => {
  const app = loadApp({
    applicationId: "app-id",
    accessKey: "access-key",
    itemPageProxy: "https://proxy.example/fetch?url={url}",
  });
  app.renderItems = () => {};
  app.refresh = () => {};
  const url5 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-5";
  const url10 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const it = {
    id: "race-item",
    url: url5,
    price: 2000,
    qty: 1,
    tax: 10,
    pointsUsed: 500,
    coupon: 0,
    couponType: "yen",
    shopUp: 0,
    priceKey: app.itemProductKey({ url: url5 }),
    priceSource: "auto",
  };
  app.__state.items = [it];
  app.callApi = async () => ({ Items: [{ ...hit }] });
  const bytes = new TextEncoder().encode(pageHtml());
  const response = () => ({
    ok: true,
    headers: { get: () => "text/html; charset=utf-8" },
    arrayBuffer: async () => bytes.buffer,
  });
  const resolvers = [];
  app.fetch = () => new Promise(resolve => resolvers.push(resolve));
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const waitFor = async condition => {
    for (let i = 0; i < 50; i++) {
      if (condition()) return;
      await tick();
    }
    assert.ok(condition());
  };

  app.enqueue(it);
  await waitFor(() => resolvers.length === 1);
  it.url = url10;
  app.enqueue(it);
  resolvers[0](response());
  await waitFor(() => resolvers.length === 2);
  assert.equal(it.price, 2000);
  assert.equal(it.pointsUsed, 500);

  resolvers[1](response());
  await waitFor(() => it.status === "ok");
  assert.equal(it.price, 3880);
  assert.equal(it.priceKey, app.itemProductKey({ url: url10 }));
  assert.equal(it.pointsUsed, 500);
});

test("価格未確認のSKUでも利用ポイントを続けて入力できる", () => {
  const url = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const { app, elements, element } = openInputApp({
    items: [{ url, shop: "example", price: "", qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen", priceKey: "__unconfirmed__" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const used = itemInput(element, it, "pointsUsed", "number");
  for (const digit of ["5", "0", "0"]) {
    used.value = String(used.value || "") + digit;
    input({ target: used });
  }
  assert.equal(it.pointsUsed, 500);
  assert.equal(+used.value, 500);

  const price = itemInput(element, it, "price", "number");
  price.value = "3000";
  input({ target: price });
  assert.equal(it.priceSource, "manual");
  assert.equal(it.pointsUsed, 500);
  assert.equal(app.calc(app.state).used, 500);
});

test("URLを消しても自動取得した変更前価格は使わず保存済み価格は残す", () => {
  const app = loadApp();
  const auto = { url: "", price: 3880, qty: 1, tax: 10, priceSource: "auto", priceKey: "example/12345#sku-10" };
  const manual = { url: "", price: 3880, qty: 1, tax: 10, priceSource: "manual", priceKey: "example/12345#sku-10" };
  const legacy = { url: "", price: 3880, qty: 1, tax: 10, priceKey: "example/12345#sku-10" };
  assert.equal(app.inclOf(auto), 0);
  assert.equal(app.inclOf(manual), 3880);
  assert.equal(app.inclOf(legacy), 0);
});

test("URLなしの保存済み手入力商品に初めてSKU URLを設定しても価格を使う", () => {
  const { app, elements, element, saved } = openInputApp({
    items: [{ url: "", shop: "", price: 3880, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  assert.equal(it.priceSource, "manual");
  const input = elements.get("items").listeners.input[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  assert.equal(it.priceKey, "__urlless__");
  const reopened = openInputApp(saved());
  assert.equal(reopened.app.state.items[0].priceKey, reopened.app.itemProductKey(reopened.app.state.items[0]));
  assert.equal(reopened.app.inclOf(reopened.app.state.items[0]), 3880);
  elements.get("items").listeners.change[0]({ target: url });
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 3880);
});

test("URLなしの商品にスキームなしのURLを入れて補正しても確定時に価格を使う", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "", shop: "", price: 3880, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  url.value = "https://" + url.value;
  input({ target: url });
  elements.get("items").listeners.change[0]({ target: url });
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 3880);
});

test("不正なURLを確定してもURLなし印を保ち、再読み込み後の修正で価格を使う", () => {
  const first = openInputApp({
    items: [{ url: "", shop: "", price: 3880, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = first.app.state.items[0];
  const input = first.elements.get("items").listeners.input[0];
  const change = first.elements.get("items").listeners.change[0];
  const url = itemInput(first.element, it, "url", "url");
  url.value = "item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  change({ target: url });
  assert.equal(it.priceKey, "__urlless__");

  const second = openInputApp(first.saved());
  const reloaded = second.app.state.items[0];
  assert.equal(reloaded.priceKey, "__urlless__");
  const fixed = itemInput(second.element, reloaded, "url", "url");
  fixed.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  second.elements.get("items").listeners.input[0]({ target: fixed });
  second.elements.get("items").listeners.change[0]({ target: fixed });
  assert.equal(reloaded.priceKey, second.app.itemProductKey(reloaded));
  assert.equal(second.app.inclOf(reloaded), 3880);
});

test("不正なURLの入力中に入れた価格もURL修正後に使う", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "", shop: "", price: 0, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  const price = itemInput(element, it, "price", "number");
  price.value = "3880";
  input({ target: price });
  assert.equal(it.priceKey, "__urlless__");

  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  change({ target: url });
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 3880);
});

test("空の価格キーは再読み込みで現在の商品に埋めない", () => {
  const url = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const { app, elements } = openInputApp({
    items: [{ url, shop: "example", price: 2800, priceKey: "", priceSource: "manual", qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  assert.equal(it.priceKey, "");
  assert.equal(app.inclOf(it), 0);

  const click = elements.get("items").listeners.click[0];
  const button = { dataset: { usePrice: it.id }, closest: selector => selector === "[data-use-price]" ? button : null };
  click({ target: button });
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 2800);
});

test("スラッシュが1本のURLでも別SKUの手入力価格を使わない", () => {
  const firstUrl = "https://item.rakuten.co.jp/example/12345/?variantId=sku-5";
  const { app, elements, element } = openInputApp({
    items: [{ url: firstUrl, shop: "example", price: 2800, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const firstKey = app.itemProductKey(it);
  assert.equal(it.priceKey, firstKey);
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https:/item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  change({ target: url });
  assert.equal(app.itemProductKey(it), "example/12345#sku-10");
  assert.equal(it.priceKey, firstKey);
  assert.equal(app.inclOf(it), 0);
});

test("brandavenueの商品URLを楽天ファッションとして解析する", () => {
  const app = loadApp();
  const parsed = app.parseUrl("https://brandavenue.rakuten.co.jp/item/NG2099/");
  assert.equal(parsed.shop, "Rakuten Fashion");
  assert.equal(parsed.code, "NG2099");
});

test("楽天ファッションのURLを確定するとURLなし印を外し、別SKUへ価格を引き継がない", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "", shop: "", price: 2800, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https://brandavenue.rakuten.co.jp/item/NG2099/";
  input({ target: url });
  change({ target: url });
  const fashionKey = app.itemProductKey(it);
  assert.ok(fashionKey);
  assert.equal(it.priceKey, fashionKey);
  assert.equal(app.inclOf(it), 2800);

  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  change({ target: url });
  assert.equal(it.priceKey, fashionKey);
  assert.equal(app.inclOf(it), 0);
});

test("楽天ファッションの商品を別商品に差し替えても旧価格を使わない", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "", shop: "", price: 2800, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https://brandavenue.rakuten.co.jp/item/NG2099/";
  input({ target: url });
  change({ target: url });
  const firstKey = app.itemProductKey(it);
  assert.equal(it.priceKey, firstKey);

  url.value = "https://brandavenue.rakuten.co.jp/item/AB1234/";
  input({ target: url });
  change({ target: url });
  assert.notEqual(app.itemProductKey(it), firstKey);
  assert.equal(it.priceKey, firstKey);
  assert.equal(app.inclOf(it), 0);
});

test("別商品の既存URLからSKU URLへ差し替えても旧価格を自動で引き継がない", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "https://books.rakuten.co.jp/rb/123456/", shop: "楽天ブックス", price: 2800, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  assert.equal(it.priceSource, "manual");
  const input = elements.get("items").listeners.input[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  elements.get("items").listeners.change[0]({ target: url });
  assert.equal(it.priceKey, "楽天ブックス/rb/123456");
  assert.equal(app.inclOf(it), 0);

  const click = elements.get("items").listeners.click[0];
  const button = { dataset: { usePrice: it.id }, closest: selector => selector === "[data-use-price]" ? button : null };
  click({ target: button });
  assert.equal(it.priceKey, app.itemProductKey(it));
  assert.equal(app.inclOf(it), 2800);
});

test("取得情報付きの旧形式商品はURLを消すと再読み込み後も価格を計算しない", () => {
  const productUrl = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const first = openInputApp({
    items: [{ url: productUrl, shop: "example", price: 3880, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen", title: "生活応援米", itemUrl: productUrl, fetchedAt: "12/10 20:00" }],
  });
  const it = first.app.state.items[0];
  assert.equal(first.app.inclOf(it), 3880);
  const input = first.elements.get("items").listeners.input[0];
  const url = itemInput(first.element, it, "url", "url");
  url.value = "";
  input({ target: url });
  assert.equal(first.app.inclOf(it), 0);

  const second = openInputApp(first.saved());
  assert.equal(second.app.inclOf(second.app.state.items[0]), 0);

  const click = first.elements.get("items").listeners.click[0];
  const button = { dataset: { usePrice: it.id }, closest: selector => selector === "[data-use-price]" ? button : null };
  click({ target: button });
  assert.equal(it.priceSource, "manual");
  assert.equal(it.priceKey, "__urlless__");
  assert.equal(first.app.inclOf(it), 3880);
});

test("取得情報のない旧形式商品はURLがあっても価格を手入力として移行し、サンプルは手入力にしない", () => {
  const normalUrl = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const sampleUrl = "https://item.rakuten.co.jp/sample-drink/water-2l-12/";
  const { app } = openInputApp({
    items: [
      { url: normalUrl, shop: "example", price: 3880, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" },
      { url: sampleUrl, shop: "sample-drink", price: 1680, qty: 1, tax: 8, pointsUsed: 0, coupon: 0, couponType: "yen" },
    ],
  });
  assert.equal(app.state.items[0].priceSource, "manual");
  assert.equal(app.state.items[1].priceSource, undefined);
});

test("楽天ブックスのURLを確定するとURLなし印を外し、別SKUへ価格を引き継がない", () => {
  const { app, elements, element } = openInputApp({
    items: [{ url: "", shop: "", price: 2800, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen" }],
  });
  const it = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];
  const url = itemInput(element, it, "url", "url");
  url.value = "https://books.rakuten.co.jp/rb/123456/";
  input({ target: url });
  change({ target: url });
  const booksKey = app.itemProductKey(it);
  assert.ok(booksKey);
  assert.equal(it.priceKey, booksKey);
  assert.equal(app.inclOf(it), 2800);

  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  change({ target: url });
  assert.equal(it.priceKey, booksKey);
  assert.equal(app.inclOf(it), 0);
});

test("取得履歴のある旧形式のURLなし商品は空の価格キーのまま価格を使う", () => {
  const productUrl = "https://item.rakuten.co.jp/example/12345/";
  const { app } = openInputApp({
    items: [{ url: "", shop: "example", price: 4000, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen", title: "旧商品", itemUrl: productUrl, fetchedAt: "12/10 20:00" }],
  });
  const it = app.state.items[0];
  assert.equal(it.priceSource, undefined);
  assert.equal(it.priceKey, "");
  assert.equal(app.inclOf(it), 4000);
});

test("旧形式の手入力倍率は移行で手入力として残り、SKU価格だけの再取得で消えない", () => {
  const url = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const { app } = openInputApp({
    items: [{ url, shop: "example", price: "", qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen", shopUp: 7 }],
  });
  const it = app.state.items[0];
  const key = app.itemProductKey(it);
  assert.equal(it.shopUpSource, "manual");
  app.applyItem(it, {
    itemName: "生活応援米 10kg",
    itemUrl: url,
    shopCode: "example",
    itemPrice: 3880,
    taxFlag: 0,
    variantId: "sku-10",
    variantTaxRate: 0.08,
    productKey: key,
    lookupMissing: "not_found",
  });
  assert.equal(it.shopUp, 7);
  assert.equal(app.shopUpRateOf(it), 7);
});

test("出所不明でも同じSKUの倍率は残し、種類変更後はショップUP欄を現在の倍率に同期する", () => {
  const url5 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-5";
  const url10 = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  const key5 = "example/12345#sku-5";
  const { app, elements, element } = openInputApp({
    items: [{ url: url5, shop: "example", price: 2280, qty: 1, tax: 10, pointsUsed: 0, coupon: 0, couponType: "yen", shopUp: 7, priceKey: key5, shopUpKey: key5, title: "生活応援米", itemUrl: url5, fetchedAt: "12/10 20:00" }],
  });
  const it = app.state.items[0];
  const key10 = "example/12345#sku-10";
  assert.equal(it.shopUpSource, undefined);
  assert.equal(app.shopUpRateOf(it), 7);
  app.applyItem(it, {
    itemName: "生活応援米 5kg",
    itemUrl: url5,
    shopCode: "example",
    itemPrice: 2280,
    taxFlag: 0,
    variantId: "sku-5",
    productKey: key5,
    lookupMissing: "not_found",
  });
  assert.equal(it.shopUp, 7);
  assert.equal(app.shopUpRateOf(it), 7);

  const input = elements.get("items").listeners.input[0];
  const shopUp = itemInput(element, it, "shopUp", "number");
  shopUp.value = "7";
  const url = itemInput(element, it, "url", "url");
  url.value = url10;
  input({ target: url });
  assert.equal(it.shopUp, 7);
  assert.equal(app.shopUpRateOf(it), 0);
  assert.equal(shopUp.value, "0");
  assert.match(app.itemHtml(it), /data-k="shopUp"[^>]*value="0"/);

  shopUp.value = "1";
  input({ target: shopUp });
  assert.equal(+it.shopUp, 1);
  assert.equal(it.shopUpSource, "manual");
  assert.equal(app.shopUpRateOf(it), 1);
});

test("保存済みサンプル行の倍率は再読み込みで手入力扱いにしない", () => {
  const url = "https://item.rakuten.co.jp/sample-drink/water-2l-12/";
  const { app } = openInputApp({
    sample: true,
    items: [{ url, shop: "sample-drink", price: 1680, qty: 2, tax: 8, pointsUsed: 0, coupon: 0, couponType: "yen", shopUp: 4 }],
  });
  const it = app.state.items[0];
  assert.equal(it.shopUpSource, undefined);
  assert.equal(it.shopUpKey, app.itemProductKey(it));
});

test("サンプル行を別商品に変えて開き直しても旧ショップ倍率は計算しない", () => {
  const first = openInputApp(null);
  const it = first.app.state.items.find(x => x.shop === "sample-drink");
  const originalKey = first.app.itemProductKey(it);
  const input = first.elements.get("items").listeners.input[0];
  const url = itemInput(first.element, it, "url", "url");
  url.value = "https://item.rakuten.co.jp/example/12345/?variantId=sku-10";
  input({ target: url });
  const price = itemInput(first.element, it, "price", "number");
  price.value = "2000";
  input({ target: price });
  assert.equal(first.app.shopUpRateOf(it), 0);

  const second = openInputApp(first.saved());
  const migrated = second.app.state.items.find(x => x.url === url.value);
  assert.equal(migrated.shopUpSource, undefined);
  assert.equal(migrated.shopUpKey, originalKey);
  assert.equal(second.app.shopUpRateOf(migrated), 0);
});
