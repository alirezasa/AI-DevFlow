import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addItem, emptyCart, subtotalCents, CartError } from "../src/cart.ts";

describe("addItem", () => {
  it("adds a new item", () => {
    const cart = addItem(emptyCart(), { sku: "A", unitPriceCents: 250, quantity: 2 });
    assert.equal(cart.items.length, 1);
  });
  it("merges quantities for the same sku", () => {
    let cart = addItem(emptyCart(), { sku: "A", unitPriceCents: 250, quantity: 1 });
    cart = addItem(cart, { sku: "A", unitPriceCents: 250, quantity: 3 });
    assert.equal(cart.items[0].quantity, 4);
  });
  it("rejects invalid quantity", () => {
    assert.throws(() => addItem(emptyCart(), { sku: "A", unitPriceCents: 1, quantity: 0 }), CartError);
  });
});

describe("subtotalCents", () => {
  it("sums line totals", () => {
    let cart = addItem(emptyCart(), { sku: "A", unitPriceCents: 250, quantity: 2 });
    cart = addItem(cart, { sku: "B", unitPriceCents: 100, quantity: 1 });
    assert.equal(subtotalCents(cart), 600);
  });
});
