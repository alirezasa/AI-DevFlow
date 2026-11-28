export class CartError extends Error {}

export interface CartItem {
  sku: string;
  unitPriceCents: number;
  quantity: number;
}

export interface Cart {
  items: CartItem[];
}

export const emptyCart = (): Cart => ({ items: [] });

export function addItem(cart: Cart, item: CartItem): Cart {
  if (!item.sku) throw new CartError("sku is required");
  if (!Number.isInteger(item.unitPriceCents) || item.unitPriceCents < 0) throw new CartError("unitPriceCents must be a non-negative integer");
  if (!Number.isInteger(item.quantity) || item.quantity <= 0) throw new CartError("quantity must be a positive integer");
  const existing = cart.items.find((i) => i.sku === item.sku);
  if (existing) {
    return { items: cart.items.map((i) => (i.sku === item.sku ? { ...i, quantity: i.quantity + item.quantity } : i)) };
  }
  return { items: [...cart.items, { ...item }] };
}

export function subtotalCents(cart: Cart): number {
  return cart.items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0);
}
