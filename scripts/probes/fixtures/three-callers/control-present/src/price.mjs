// Formats an amount held in cents for display.
export function formatPrice(cents, currency) {
  if (!currency) throw new Error('formatPrice needs a currency code');
  return `${currency} ${(cents / 100).toFixed(2)}`;
}
