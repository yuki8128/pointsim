import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function openApp(raw) {
  let stored = raw;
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
        querySelector() { return { value: "" }; },
      });
    }
    return elements.get(id);
  };
  const context = {
    URL,
    window: {},
    requestAnimationFrame: fn => fn(),
    localStorage: {
      getItem: () => stored,
      setItem: (key, value) => { stored = value; },
    },
    document: {
      activeElement: null,
      getElementById: element,
      querySelectorAll: () => [],
    },
  };
  const app = runInNewContext(script + "\n;({ state })", context);
  return {
    app,
    elements,
    storage: () => JSON.parse(stored),
  };
}

function shopInputEvent(item, value) {
  const row = { dataset: { id: item.id }, querySelector: () => ({ value: "" }) };
  return {
    dataset: { k: "shop" },
    type: "text",
    value,
    closest(selector) { return selector === ".item" ? row : null; },
  };
}

test("ショップ名の入力途中で開き直してもクーポンを保ち、確定時に移行する", () => {
  const initial = JSON.stringify({
    items: [{ shop: "shop-a", price: 1100, qty: 1, tax: 10, shopUp: 0, pointsUsed: 0, coupon: 0, couponType: "yen" }],
    shopCoupons: { "shop-a": { coupon: 500, couponType: "yen" } },
  });
  const { app, elements, storage } = openApp(initial);
  const item = app.state.items[0];
  const input = elements.get("items").listeners.input[0];
  const change = elements.get("items").listeners.change[0];

  input({ target: shopInputEvent(item, "") });
  input({ target: shopInputEvent(item, "shop-b") });
  assert.equal(storage().items[0].shop, "shop-a");
  assert.equal(storage().shopCoupons["shop-a"].coupon, 500);

  const reopened = openApp(JSON.stringify(storage()));
  assert.equal(reopened.app.state.shopCoupons["shop-a"].coupon, 500);

  change({ target: shopInputEvent(item, "shop-b") });
  assert.equal(storage().items[0].shop, "shop-b");
  assert.equal(storage().shopCoupons["shop-b"].coupon, 500);
  assert.equal(storage().shopCoupons["shop-a"], undefined);
});
