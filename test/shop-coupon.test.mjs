import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function openCart(saved) {
  return runInNewContext(script + "\n;({ state, calc, rememberShopEditStart, finishShopEdit })", {
    URL, window: {},
    localStorage: { getItem: () => JSON.stringify(saved) },
    document: {
      getElementById: () => ({ style: {}, addEventListener() {} }),
      querySelectorAll: () => [],
    },
  });
}

function item(price, options = {}) {
  return { shop: "shop-a", price, qty: 1, tax: 10, shopUp: 0, pointsUsed: 0, coupon: 0, couponType: "yen", ...options };
}

test("店内全商品対象クーポンは商品価格比で按分し、端数を価格の高い商品から割り振る", () => {
  const { state, calc } = openCart({
    items: [item(4400), item(2200)],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
  });
  const r = calc(state);
  const [first, second] = state.items;
  assert.equal(r.perItem[first.id].shopCoupon, 334);
  assert.equal(r.perItem[second.id].shopCoupon, 166);
  assert.equal(r.coupon, 500);
  assert.equal(r.discountedIncl, 6100);
  assert.equal(r.perItem[first.id].ex, 3666);
  assert.equal(r.perItem[second.id].ex, 1834);
});

test("店内全商品対象の%OFFクーポンは注文合計から値引き額を求めて按分する", () => {
  const { state, calc } = openCart({
    items: [item(1999, { qty: 2 })],
    shopCoupons: { "shop-a": { coupon: 30, couponType: "percent" } },
  });
  const r = calc(state);
  assert.equal(r.coupon, 1199);
  assert.equal(r.discountedIncl, 2799);
  assert.equal(r.perItem[state.items[0].id].shopCoupon, 1199);
});

test("商品指定クーポンと店内クーポンを重ね、ポイント利用は両方を引いた残額に収める", () => {
  const { state, calc } = openCart({
    items: [item(1100, { coupon: 200, pointsUsed: 800 }), item(2200)],
    shopCoupons: { "shop-a": { coupon: 510, couponType: "yen" } },
  });
  const r = calc(state);
  const [first, second] = state.items;
  assert.equal(r.perItem[first.id].shopCoupon, 170);
  assert.equal(r.perItem[second.id].shopCoupon, 340);
  assert.equal(r.perItem[first.id].coupon, 370);
  assert.equal(r.perItem[first.id].used, 730);
  assert.equal(r.used, 730);
  assert.equal(r.payable, 1860);
});

test("計算対象外の商品には按分せず、クーポン後の金額で買いまわりを判定する", () => {
  const { state, calc } = openCart({
    items: [item(1000, { included: false }), item(1000)],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
  });
  const r = calc(state);
  const included = state.items[1];
  assert.equal(r.perItem[included.id].shopCoupon, 500);
  assert.equal(r.groups[0].incl, 500);
  assert.equal(r.camp.qualifying, 0);
});

test("店内クーポンは同じショップだけに適用し、他ショップの商品には按分しない", () => {
  const { state, calc } = openCart({
    items: [item(1000), item(2000, { shop: "shop-b" })],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
  });
  const r = calc(state);
  const [first, second] = state.items;
  assert.equal(r.perItem[first.id].shopCoupon, 500);
  assert.equal(r.perItem[second.id].shopCoupon, 0);
  assert.equal(r.perItem[second.id].coupon, 0);
});

test("保存済みの店内クーポンはショップ名を正規化し、円引きは商品合計・%OFFは0〜100に収める", () => {
  const { state } = openCart({
    items: [item(1000), item(2000, { shop: "shop-b" })],
    shopCoupons: {
      " shop-a ": { coupon: "1500.9" },
      "shop-b": { coupon: 120.5, couponType: "percent" },
      "shop-c": { coupon: 100, couponType: "yen" },
    },
  });
  assert.equal(state.shopCoupons["shop-a"].coupon, 1000);
  assert.equal(state.shopCoupons["shop-a"].couponType, "yen");
  assert.equal(state.shopCoupons["shop-b"].coupon, 100);
  assert.equal(state.shopCoupons["shop-b"].couponType, "percent");
  assert.equal(state.shopCoupons["shop-c"], undefined);
});

test("店内クーポンを使っても手入力倍率では商品別ポイントの合計がカゴの合計と一致する", () => {
  const { state, calc } = openCart({
    items: [item(4400), item(2200)],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
    ovOn: true,
    ovVal: 10,
  });
  const r = calc(state);
  const itemPoints = Object.values(r.perItem).reduce((sum, p) => sum + p.pts, 0);
  assert.equal(itemPoints, r.total);
  assert.equal(r.total, 550);
});

test("商品クーポンで使い切れない店内クーポンは残額のある商品へ再配分する", () => {
  const { state, calc } = openCart({
    items: [item(1100, { coupon: 1000 }), item(2200)],
    shopCoupons: { "shop-a": { coupon: 600, couponType: "yen" } },
  });
  const r = calc(state);
  const [first, second] = state.items;
  assert.equal(r.perItem[first.id].shopCoupon, 100);
  assert.equal(r.perItem[second.id].shopCoupon, 500);
  assert.equal(r.coupon, 1600);
  assert.equal(r.discountedIncl, 1700);
  assert.equal(r.payable, 1700);
});

test("税抜対象額がゼロでも税込請求分のカード通常ポイントを商品へ配分する", () => {
  const { state, calc } = openCart({
    items: [item(11000, { coupon: 10000 })],
  });
  const r = calc(state);
  const p = r.perItem[state.items[0].id];
  const cardLine = r.lines.find(line => line.label === "楽天カード（通常分）");
  assert.equal(cardLine.pts, 10);
  assert.equal(p.ex, 0);
  assert.equal(p.incl, 1000);
  assert.equal(p.pts, 10);
  assert.equal(p.net, 990);
  assert.equal(Object.values(r.perItem).reduce((sum, it) => sum + it.pts, 0), r.total);
});


test("空欄を経由したショップ名の書き直しでも店内クーポンを引き継ぐ", () => {
  const { state, rememberShopEditStart, finishShopEdit } = openCart({
    items: [item(1100)],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
  });
  const input = { dataset: {} };
  rememberShopEditStart(input, "shop-a");
  state.items[0].shop = "";
  rememberShopEditStart(input, "");
  state.items[0].shop = "shop-b";
  finishShopEdit(state.items[0], input);
  assert.equal(state.shopCoupons["shop-b"].coupon, 500);
  assert.equal(state.shopCoupons["shop-a"], undefined);
  assert.equal(input.dataset.editStartShop, undefined);
});

test("税抜対象額がゼロでも買いまわり増分を税込残額へ配分する", () => {
  const { state, calc } = openCart({
    items: [item(11000, { coupon: 10000 })],
    priorShops: 1,
    priorEx: 3300,
  });
  const r = calc(state);
  const p = r.perItem[state.items[0].id];
  assert.equal(r.camp.pts, 33);
  assert.equal(p.ex, 0);
  assert.equal(p.incl, 1000);
  assert.equal(p.pts, 43);
  assert.equal(Object.values(r.perItem).reduce((sum, it) => sum + it.pts, 0), r.total);
});
