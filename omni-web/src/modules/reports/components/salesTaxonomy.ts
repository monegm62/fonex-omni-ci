import type { TFunction } from 'i18next';

// Sales Insights taxonomy (owner FINAL, wayfinder #22, 2026-12-19): the API
// stores these keys as built; the dashboard only shows their labels.
export const SALES_OUTCOMES = [
  'confirmed_sale',
  'abandoned_order',
  'inquiry_only',
  'not_sales',
  'still_open',
] as const;
export const SALES_CAUSES = [
  'price',
  'out_of_stock',
  'payment_issue',
  'delivery_cost',
  'delivery_time',
  'competitor',
  'no_response',
  'other',
] as const;
const KNOWN = new Set<string>([...SALES_OUTCOMES, ...SALES_CAUSES]);

/** The label of a stored outcome or cause; any other value (an order status) as it is. */
export function salesLabel(t: TFunction, value: string): string {
  return KNOWN.has(value) ? t(`reports.salesTaxonomy.${value}`) : value;
}

/** A cause is recorded only for an abandoned order. */
export function rootCauseApplies(type: string | undefined): boolean {
  return !type || type === 'abandoned_order';
}
