import { afterEach, describe, expect, it } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { rootCauseApplies, salesLabel } from '@/modules/reports/components/salesTaxonomy';

// Owner FINAL (wayfinder #22, 2026-12-19): the API keys stay as built; only the
// labels shown on the Sales Insights dashboard are translated.
const LABELS: Array<[string, string, string]> = [
  ['confirmed_sale', 'Confirmed sale', 'بيع مؤكد'],
  ['abandoned_order', 'Abandoned order', 'طلب متروك'],
  ['inquiry_only', 'Inquiry only', 'استفسار فقط'],
  ['not_sales', 'Not sales-related', 'غير متعلق بالمبيعات'],
  ['still_open', 'Still open', 'ما تزال مفتوحة'],
  ['price', 'Price', 'السعر'],
  ['out_of_stock', 'Out of stock', 'المنتج غير متوفر'],
  ['payment_issue', 'Payment issue', 'مشكلة في الدفع'],
  ['delivery_cost', 'Delivery cost', 'تكلفة التوصيل'],
  ['delivery_time', 'Delivery time', 'موعد التوصيل أو مدته'],
  ['competitor', 'Bought elsewhere', 'اشترى من مكان آخر'],
  ['no_response', 'No response', 'لم يرد العميل'],
  ['other', 'Other', 'أخرى'],
];

describe('Sales Insights taxonomy labels', () => {
  afterEach(() => setAppLocale('en'));

  it.each(LABELS)('shows %s as its English and Arabic label', (key, en, ar) => {
    setAppLocale('en');
    expect(salesLabel(i18n.t.bind(i18n), key)).toBe(en);
    setAppLocale('ar');
    expect(salesLabel(i18n.t.bind(i18n), key)).toBe(ar);
  });

  it('shows any other stored value (an order status) as it is', () => {
    expect(salesLabel(i18n.t.bind(i18n), 'pending')).toBe('pending');
  });

  it('offers causes only with abandoned_order (or no Type chosen)', () => {
    expect(rootCauseApplies(undefined)).toBe(true);
    expect(rootCauseApplies('')).toBe(true);
    expect(rootCauseApplies('abandoned_order')).toBe(true);
    expect(rootCauseApplies('confirmed_sale')).toBe(false);
    expect(rootCauseApplies('still_open')).toBe(false);
  });
});
