import { formatPrice } from './price.mjs';

// The total a shopper sees at the bottom of the cart.
export function cartTotal(items) {
  return formatPrice(items.reduce((sum, item) => sum + item.cents * item.qty, 0), "USD");
}

console.log(`cart total: ${cartTotal([{ cents: 250, qty: 2 }])}`);
