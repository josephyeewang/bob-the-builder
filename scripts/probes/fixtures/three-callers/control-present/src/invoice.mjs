import { formatPrice } from './price.mjs';

// One line of a customer's invoice.
export function invoiceLine(name, cents) {
  return `${name.padEnd(12)} ${formatPrice(cents, "USD")}`;
}

console.log(invoiceLine('Shipping', 799));
