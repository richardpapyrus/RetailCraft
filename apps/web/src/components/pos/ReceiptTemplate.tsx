import React from 'react';
import { formatCurrency } from '@/lib/useAuth';
import { receiptNumber, businessTimeZone } from '@/lib/format';
import { API_URL } from '@/lib/api';

interface ReceiptTemplateProps {
    sale: any;
    user: any;
    store?: any;
    /**
     * A reprint of a recorded sale (Sales history, dashboard). The receipt is
     * a historical record: every transaction detail — when, who, for whom,
     * what, how much — comes from the sale itself, never from whoever is
     * reprinting it, and it is marked as a reprint so it can't pass as a
     * second original.
     */
    reprint?: boolean;
}

export default function ReceiptTemplate({ sale, user, store: propStore, reprint = false }: ReceiptTemplateProps) {
    if (!sale) return null;

    // On a reprint the caller resolves the sale's own branch; never fall back
    // to the viewer's branch, which would print another shop's address.
    const store = propStore || (reprint ? {} : user?.store) || {};

    // When, who and for whom — taken from the record. The live POS receipt
    // keeps its fallbacks (its in-memory sale is built by this very cashier).
    const saleTime = new Date(reprint ? sale.createdAt : (sale.date || sale.createdAt));
    const timeZone = businessTimeZone(user?.tenant?.currency || user?.currency, user?.tenant?.locale || user?.locale);
    const cashierName: string | undefined = reprint ? sale.user?.name : (sale.user?.name || user?.name);
    const customerName: string | undefined = sale.customerName || sale.customer?.name;
    // Use Business Name (Tenant) as the main header, fallback to Store Name.
    const siteName = user?.tenant?.name || user?.tenantName || store.name || 'My Store';

    // This template renders two different shapes: the POS's in-memory sale
    // (tax / change / discount) and a Sale row from the API (taxTotal /
    // changeGiven / discountTotal). Only subtotal and discount used to carry a
    // fallback for both, so any receipt built from a server record silently
    // dropped the Tax line entirely and printed the change as zero.
    // Normalising all of them in one place keeps every row consistent.
    const num = (value: unknown) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    };

    const taxValue = num(sale.taxTotal ?? sale.tax);
    const discountValue = num(sale.discountTotal ?? sale.discount);
    const totalValue = num(sale.total);
    // Subtotal is the pre-tax, pre-discount figure. The old fallback subtracted
    // tax only, which under-reported it by the discount amount.
    const subtotalValue = sale.subtotal !== undefined && sale.subtotal !== null
        ? num(sale.subtotal)
        : totalValue - taxValue + discountValue;
    // Total actually handed over: the sum of the recorded payments, or the
    // cash the POS says was tendered, falling back to the sale total.
    const paidValue = Array.isArray(sale.payments) && sale.payments.length > 0
        ? sale.payments.reduce((sum: number, p: any) => sum + num(p.amount), 0)
        : sale.tendered !== undefined && sale.tendered !== null
            ? num(sale.tendered)
            : totalValue;

    const tenderedValue = paidValue;

    // Change is DERIVED, not read off the record. SalesService computes it
    // (sales.service.ts:267) but never writes it to the Sale row, so the
    // changeGiven column sits at its 0.0 default on every sale — trusting it
    // printed 0.00, or nothing at all, on every receipt. Paid minus total is
    // always available and always correct, on both the live POS receipt and a
    // reprint from Sales history. The stored value still wins if it is ever
    // populated later.
    const storedChange = num(sale.changeGiven ?? sale.change);
    const changeValue = storedChange > 0
        ? storedChange
        : Math.max(0, paidValue - totalValue);

    // Loyalty. The sale's discount total includes any points redeemed, so split
    // it: points get their own labelled line and only the rest shows as
    // "Discount" — otherwise the same money appeared twice on the receipt.
    // loyaltyDiscountAmount is recorded by the server; an offline sale has no
    // server record yet, so fall back to points × today's rate.
    const pointsUsed = num(sale.loyaltyPointsUsed ?? sale.redeemPoints);
    const pointsEarned = num(sale.loyaltyPointsEarned);
    const pointsValue = pointsUsed > 0
        ? Math.min(
            discountValue,
            // A reprint uses only the recorded amount: today's redeem rate
            // may differ from the one in force when the sale was made.
            num(sale.loyaltyDiscountAmount) || (reprint ? 0 : pointsUsed * (Number(user?.tenant?.loyaltyRedeemRate) || 0.10)),
        )
        : 0;
    const otherDiscountValue = Math.max(0, discountValue - pointsValue);
    // Only the POS knows the balance right after the sale; reprints omit it.
    const pointsBalance = sale.customerPointsBalance;

    // Effective tax rate, shown only when it can be derived cleanly, so the
    // customer can see what they were charged rather than a bare figure.
    const taxableValue = subtotalValue - discountValue;
    const taxRateLabel = taxValue > 0 && taxableValue > 0
        ? `${(Math.round((taxValue / taxableValue) * 1000) / 10).toFixed(1).replace(/\.0$/, '')}%`
        : null;

    // Receipt width adapts to exactly 100% of the printer's printable bounds (usually 72mm for an 80mm roll).
    return (
        <div id="receipt-print-area" className="hidden print:block w-full bg-white text-black font-mono text-[11px] leading-tight pt-2">
            <style jsx global>{`
                @media print {
                    @page { margin: 0; }
                    body { visibility: hidden; }
                    #receipt-print-area {
                        visibility: visible;
                        position: absolute;
                        left: 0;
                        top: 0;
                        width: 100%;
                    }
                    #receipt-print-area * {
                        visibility: visible;
                    }

                    /* 
                       Fix for vertical 1-page cutoff:
                       Allow the body to expand to the full height of the absolute receipt
                    */
                    html, body {
                        min-height: 100vh !important;
                        height: max-content !important;
                        overflow: visible !important;
                    }
                }
            `}</style>

            {/* --- HEADER --- */}
            <div className="text-center mb-4">
                {/* Logo Logic: Prefer Tenant Logo, then Store Logo */}
                {(user?.tenantLogo || store.logoUrl) && (
                    <div className="flex justify-center mb-3">
                        {/* Grayscale & Contrast for Thermal Printing */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            src={(user?.tenantLogo || store.logoUrl).startsWith('http') ? (user?.tenantLogo || store.logoUrl) : `${API_URL}${user?.tenantLogo || store.logoUrl}`}
                            alt="Logo"
                            className="max-h-12 object-contain grayscale contrast-125 brightness-90"
                        />
                    </div>
                )}

                <h1 className="text-lg font-bold uppercase tracking-wider mb-1">{siteName}</h1>

                <div className="text-[10px] text-gray-800 space-y-0.5">
                    {store.address && <p>{store.address}</p>}
                    {store.phone && <p>Tel: {store.phone}</p>}
                    {store.email && <p>{store.email}</p>}
                    {store.website && <p>{store.website}</p>}
                </div>

                {store.receiptHeader && (
                    <div className="mt-3 text-[10px] italic border-t border-b border-black py-1 mx-2">
                        {store.receiptHeader}
                    </div>
                )}
            </div>

            {/* --- METADATA --- */}
            <div className="mb-4 text-[10px]">
                <div className="flex justify-between border-b border-black pb-1 mb-1">
                    <div className="text-left">
                        <p>{saleTime.toLocaleDateString(undefined, { timeZone })}</p>
                        <p>{saleTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone })}</p>
                    </div>
                    <div className="text-right">
                        <p>Rcpt: {receiptNumber(sale.id)}</p>
                        {cashierName && <p>Cashier: {cashierName.split(' ')[0]}</p>}
                    </div>
                </div>
                {customerName && (
                    <p className="font-bold">Customer: {customerName}</p>
                )}
                {reprint && (
                    <div className="text-center mt-2 border border-black py-1">
                        <p className="font-bold tracking-widest">*** REPRINT ***</p>
                        <p className="text-[9px]">
                            Printed {new Date().toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone })}
                        </p>
                    </div>
                )}
            </div>

            {/* --- ITEMS --- */}
            <div className="mb-4 border-b-2 border-black pb-2">
                <table className="w-full text-left text-[10px]">
                    <thead>
                        <tr className="uppercase border-b border-black">
                            <th className="pb-1 w-[40%]">Item</th>
                            <th className="pb-1 text-right w-[20%]">Price</th>
                            <th className="pb-1 text-center w-[15%]">Qty</th>
                            <th className="pb-1 text-right w-[25%]">Total</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-dotted divide-gray-400">
                        {sale.items.map((item: any, idx: number) => {
                            // Logic to handle both SaleItem (history) and CartItem (POS) structures
                            const price = Number(item.priceAtSale || item.unitPrice || item.price || 0);
                            const name = item.product?.name || item.name || 'Unknown Item';
                            const qty = item.quantity || item.cartQty || 0;

                            return (
                                <tr key={idx}>
                                    <td className="py-1 pr-1 align-top">
                                        <span className="font-bold block">{name}</span>
                                        {price === 0 && <span className="text-[8px] text-red-500 block italic">Price Unknown</span>}
                                    </td>
                                    <td className="py-1 text-right align-top">
                                        {formatCurrency(price, user?.currency, user?.locale)}
                                    </td>
                                    <td className="py-1 text-center align-top">{qty}</td>
                                    <td className="py-1 text-right font-bold align-top">
                                        {formatCurrency(price * qty, user?.currency, user?.locale)}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {/* --- TOTALS --- */}
            <div className="mb-6 space-y-1 text-[11px] pr-1">
                <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>{formatCurrency(subtotalValue, user?.currency, user?.locale)}</span>
                </div>

                {otherDiscountValue > 0.005 && (
                    <div className="flex justify-between text-black">
                        <span>Discount</span>
                        <span>-{formatCurrency(otherDiscountValue, user?.currency, user?.locale)}</span>
                    </div>
                )}

                {pointsValue > 0 && (
                    <div className="flex justify-between text-black">
                        <span>Loyalty points ({pointsUsed.toLocaleString()} pts)</span>
                        <span>-{formatCurrency(pointsValue, user?.currency, user?.locale)}</span>
                    </div>
                )}

                {taxValue > 0 && (
                    <div className="flex justify-between">
                        <span>Tax{taxRateLabel ? ` (${taxRateLabel})` : ''}</span>
                        <span>{formatCurrency(taxValue, user?.currency, user?.locale)}</span>
                    </div>
                )}

                <div className="border-t border-dashed border-black my-1"></div>

                <div className="flex justify-between font-black text-lg my-1">
                    <span>TOTAL</span>
                    <span>{formatCurrency(totalValue, user?.currency, user?.locale)}</span>
                </div>

                <div className="border-b border-black mb-2"></div>

                {sale.payments && sale.payments.length > 0 ? (
                    <div className="space-y-1 mb-2">
                        {sale.payments.map((p: any, i: number) => (
                            <div key={i} className="flex justify-between font-bold">
                                <span>{p.method}</span>
                                <span>{formatCurrency(p.amount, user?.currency, user?.locale)}</span>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="flex justify-between font-bold">
                        <span>{sale.paymentMethod || 'CASH'}</span>
                        <span>{formatCurrency(tenderedValue, user?.currency, user?.locale)}</span>
                    </div>
                )}

                {/* Only meaningful on a cash sale — a card/transfer receipt showing
                    "Change 0.00" is just noise on the customer's copy. */}
                {changeValue > 0 && (
                    <div className="flex justify-between">
                        <span>Change</span>
                        <span>{formatCurrency(changeValue, user?.currency, user?.locale)}</span>
                    </div>
                )}

                {(pointsEarned > 0 || pointsBalance !== undefined && pointsBalance !== null) && (
                    <div className="border-t border-dashed border-black mt-2 pt-1 space-y-0.5 text-[10px]">
                        {pointsEarned > 0 && (
                            <div className="flex justify-between">
                                <span>Points earned</span>
                                <span>+{pointsEarned.toLocaleString()} pts</span>
                            </div>
                        )}
                        {pointsBalance !== undefined && pointsBalance !== null && (
                            <div className="flex justify-between font-bold">
                                <span>Points balance</span>
                                <span>{num(pointsBalance).toLocaleString()} pts</span>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* --- FOOTER --- */}
            <div className="text-center space-y-3">
                {store.receiptFooter ? (
                    <div className="text-[10px] whitespace-pre-wrap">{store.receiptFooter}</div>
                ) : (
                    <div className="text-[10px] font-bold">Thank you for shopping with us!</div>
                )}

                <p className="text-[10px] text-gray-400 mt-4">RetailCraft POS</p>
            </div>
        </div>
    );
}
