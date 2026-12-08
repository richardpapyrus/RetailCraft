export const formatCurrency = (amount: number | string | undefined | null, currency = 'USD', locale = 'en-US') => {
    const validAmount = Number(amount) || 0;
    // Force en-NG locale for NGN to ensure ₦ symbol is shown instead of NGN code
    const formatLocale = currency === 'NGN' ? 'en-NG' : locale;
    return new Intl.NumberFormat(formatLocale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(validAmount);
};

// The one receipt number shown everywhere a sale is identified — printed
// receipt, Sale Complete box, customer page, sales history. First 8 characters
// of the sale ID: Sales search matches it (case-insensitive, "#" optional) and
// it matches the "Sale #…" notes on stock movements and refunds.
export const receiptNumber = (id: string | undefined | null) =>
    id ? `#${id.slice(0, 8).toUpperCase()}` : '';

// Time zone a receipt's date and time are printed in. A sale is stamped in
// UTC; printing it in the *viewer's* browser zone meant the same sale showed
// 15:52 at the till in Lagos and 09:52 when reprinted from a laptop abroad.
// There is no time-zone setting on Store or Tenant, so infer the business's
// zone from its own currency / locale where that identifies exactly one zone,
// and only fall back to the browser when it does not (e.g. USD, en-US).
const ZONE_BY_CURRENCY: Record<string, string> = {
    NGN: 'Africa/Lagos',
    GHS: 'Africa/Accra',
    KES: 'Africa/Nairobi',
    ZAR: 'Africa/Johannesburg',
    GBP: 'Europe/London',
};
const ZONE_BY_REGION: Record<string, string> = {
    NG: 'Africa/Lagos',
    GH: 'Africa/Accra',
    KE: 'Africa/Nairobi',
    ZA: 'Africa/Johannesburg',
    GB: 'Europe/London',
};
export const businessTimeZone = (currency?: string | null, locale?: string | null): string | undefined => {
    if (currency && ZONE_BY_CURRENCY[currency.toUpperCase()]) return ZONE_BY_CURRENCY[currency.toUpperCase()];
    const region = locale?.split(/[-_]/)[1]?.toUpperCase();
    return region ? ZONE_BY_REGION[region] : undefined;
};
