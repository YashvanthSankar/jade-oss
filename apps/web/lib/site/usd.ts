/**
 * The pricing's dollar hint (Task 9 of the redesign): Jade charges in rupees, and visitors from abroad read prices in
 * dollars. One fixed rate, in this one place, and always shown as approximate ("~$11"). It is not a quote: the card's
 * bank does the real conversion at its own rate.
 */
export const INR_PER_USD = 88;

/** "~$11" for an amount in rupee paise; null for any other currency, or for nothing to pay. */
export function approxUsd(amountMinor: number, currency: string): string | null {
  if (currency.toUpperCase() !== "INR" || amountMinor <= 0) return null;
  return `~$${Math.max(1, Math.round(amountMinor / 100 / INR_PER_USD))}`;
}
