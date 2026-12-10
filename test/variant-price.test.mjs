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
      querySelectorAll: () => [],
    },
  };
  runInNewContext(script, app);
  return app;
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
  assert.equal(it.shopUp, 0);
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
