// Formats an amount held in cents for display.
export function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
