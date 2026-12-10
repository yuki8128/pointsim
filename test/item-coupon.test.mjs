import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function openCart(saved) {
  return runInNewContext(script + "\n;({ state, calc })", {
    URL, window: {},
    localStorage: { getItem: () => JSON.stringify(saved) },
    document: {
      getElementById: () => ({ style: {}, addEventListener() {} }),
      querySelectorAll: () => [],
    },
  });
}

function item(price, options = {}) {
  return { shop: "shop-a", price, qty: 1, tax: 10, shopUp: 0, pointsUsed: 0, coupon: 0, ...options };
}

function earned(result, label) {
  return result.lines.find(line => line.label === label).pts;
}

test("商品指定クーポンは税込支払額と税抜ポイント対象額から同額を引く", () => {
  const { state, calc } = openCart({ items: [item(11000, { coupon: 300 })] });
  const r = calc(state);
  assert.equal(r.cartIncl, 11000);
  assert.equal(r.cartEx, 10000);
  assert.equal(r.coupon, 300);
  assert.equal(r.discountedIncl, 10700);
  assert.equal(r.discountedEx, 9700);
  assert.equal(r.payable, 10700);
  assert.equal(earned(r, "楽天市場 通常ポイント"), 97);
  assert.equal(earned(r, "楽天カード（通常分）"), 107);
  assert.equal(earned(r, "楽天カード（特典分）"), 97);
  assert.equal(earned(r, "楽天モバイル"), 388);
  const perItem = r.perItem[state.items[0].id];
  assert.equal(perItem.incl, 10700);
  assert.equal(perItem.ex, 9700);
  assert.equal(perItem.net, perItem.incl - perItem.pts);
});

test("買いまわりの1,000円判定にはクーポン値引き後・ポイント利用前の金額を使う", () => {
  const { state, calc } = openCart({ items: [item(1000, { coupon: 1 })] });
  assert.equal(calc(state).camp.qualifying, 0);
  state.items[0].coupon = 0;
  state.items[0].pointsUsed = 1000;
  assert.equal(calc(state).camp.qualifying, 1);
});

test("クーポン適用後の残額を超えるポイント利用は切り詰め、商品別とカゴの実質価格に反映する", () => {
  const { state, calc } = openCart({ items: [item(1100, { coupon: 600, pointsUsed: 1100 })] });
  const r = calc(state);
  assert.equal(r.used, 500);
  assert.equal(r.payable, 0);
  assert.equal(earned(r, "楽天カード（通常分）"), 0);
  const perItem = r.perItem[state.items[0].id];
  assert.equal(perItem.used, 500);
  assert.equal(perItem.net, perItem.incl - perItem.pts);
  assert.equal(Object.values(r.perItem).reduce((sum, it) => sum + it.pts, 0), r.total);
  assert.equal(state.items[0].pointsUsed, 1100);
  state.items[0].coupon = 0;
  assert.equal(calc(state).used, 1100);
});

test("同じショップでは商品ごとのクーポンだけを引き、買いまわり判定とポイント配分は値引き後の合計で行う", () => {
  const { state, calc } = openCart({ items: [
    item(1100, { coupon: 200, shopUp: 2 }),
    item(2200, { coupon: 0 }),
  ], priorShops: 1 });
  const r = calc(state);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].incl, 3100);
  assert.equal(r.camp.qualifying, 1);
  assert.equal(earned(r, "ショップUP"), 16);
  assert.equal(Object.values(r.perItem).reduce((sum, it) => sum + it.pts, 0), r.total);
});

test("保存済みの円引きクーポンは整数かつ税込小計の範囲に収め、計算対象外の商品分はカゴに入れない", () => {
  const { state, calc } = openCart({ items: [
    item(1100, { coupon: -1 }),
    item(1100, { coupon: "500.9" }),
    item(1000, { qty: 2, coupon: 99999 }),
    item(2200, { coupon: 300, included: false }),
  ] });
  assert.deepEqual(Array.from(state.items, it => it.coupon), [0, 500, 2000, 300]);
  const r = calc(state);
  assert.equal(r.coupon, 2500);
  assert.equal(r.discountedIncl, 1700);
  assert.equal(r.payable, 1700);
});

test("%OFFクーポンは1個ごとの値引き額を切り捨ててから個数分を計算する", () => {
  const { state, calc } = openCart({ items: [item(1999, { qty: 2, coupon: 30, couponType: "percent" })] });
  assert.equal(state.items[0].coupon, 30);
  const r = calc(state);
  assert.equal(r.coupon, 1198);
  assert.equal(r.cartIncl, 3998);
  assert.equal(r.discountedIncl, 2800);
  assert.equal(r.discountedEx, 2436);
  assert.equal(r.payable, 2800);
  assert.equal(earned(r, "楽天市場 通常ポイント"), 24);
});

test("%OFFの入力値は0〜100に収め、円引きの入力値とは区別して保存する", () => {
  const { state } = openCart({ items: [
    item(1100, { coupon: -1, couponType: "percent" }),
    item(1100, { coupon: 150, couponType: "percent" }),
    item(1100, { coupon: "500.9", couponType: "yen" }),
  ] });
  assert.deepEqual(Array.from(state.items, it => it.coupon), [0, 100, 500]);
  assert.deepEqual(Array.from(state.items, it => it.couponType), ["percent", "percent", "yen"]);
});

test("%OFFは小数の率でも1円未満を切り捨て、整数ちょうどの値引きを下回らない", () => {
  const { calc, state } = openCart({ items: [
    item(1999, { coupon: 12.5, couponType: "percent" }),
    item(2000, { coupon: 30, couponType: "percent" }),
  ] });
  const r = calc(state);
  assert.equal(r.perItem[state.items[0].id].coupon, 249);
  assert.equal(r.perItem[state.items[1].id].coupon, 600);
  assert.equal(r.coupon, 849);
});
