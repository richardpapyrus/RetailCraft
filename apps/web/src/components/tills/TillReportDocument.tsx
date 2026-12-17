"use client";

import { useState } from 'react';
import { API_URL } from '@/lib/api';
import { formatCurrency } from '@/lib/useAuth';
import { receiptNumber } from '@/lib/format';

// The printed (A4) form of a till session report.
//
// NOTE ON PRINT STYLES: globals.css ships 80mm thermal-receipt print CSS that
// forces an 80mm page, hides <body>, and display:none's any element carrying
// .bg-white, .rounded, .rounded-lg, .shadow*, .absolute, .fixed, header/nav/
// aside… or any <div> whose inline style contains "left", "right", "bottom",
// "z-index" or "box-shadow". That is what made the on-screen summary cards
// vanish from the printout. This document therefore uses NO Tailwind classes,
// NO inline styles and no <header>/<nav>/<aside>: everything is styled by the
// trd-* rules below, and @page is re-declared later in document order so it
// wins over the 80mm receipt page.

export interface TillReportStore {
    name?: string;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    website?: string | null;
    logoUrl?: string | null;
}

interface Props {
    data: any;
    store: TillReportStore | null;
    tenantName?: string;
    tenantLogo?: string;
    printedBy?: string;
    currency?: string;
    locale?: string;
    timeZone?: string;
    /** 'print' (default): the node window.print() shows. 'pdf': the hidden copy html2pdf captures. */
    mode?: 'print' | 'pdf';
    /** When the document was generated; re-stamped at the moment of download. */
    generatedAt?: Date;
}

export const methodLabel = (method: string) => {
    const s = String(method || '').replace(/_/g, ' ').toLowerCase();
    return s.charAt(0).toUpperCase() + s.slice(1);
};

// html2pdf captures at the printable width (A4 minus margins), not the
// element's own width — anything wider is cropped — so the PDF copy is laid
// out at exactly that width (see the html2pdf note in memory/TillAuditDocument).
export const TILL_REPORT_PDF_MARGIN_MM: [number, number, number, number] = [12, 12, 14, 12]; // top, right, bottom, left
const PDF_WIDTH_PX = Math.floor((210 - TILL_REPORT_PDF_MARGIN_MM[1] - TILL_REPORT_PDF_MARGIN_MM[3]) * 96 / 25.4);
export const TILL_REPORT_PDF_ID = 'till-report-pdf';

const STYLES = `
#till-report-print { display: none; }
@media print {
    @page {
        size: A4 portrait;
        margin: 12mm 12mm 16mm 12mm;
        @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt Inter, Arial, sans-serif; color: #6B7280; }
    }
    html, body { background: #FFFFFF !important; height: auto !important; overflow: visible !important; }
    body > *:not(#till-report-print) { display: none !important; }
    #till-report-print { display: block !important; visibility: visible !important; position: static !important; width: 100% !important; }
    #till-report-print * { visibility: visible !important; }
}
.trd-doc { box-sizing: border-box; background: #FFFFFF; font-family: Inter, 'Helvetica Neue', Arial, sans-serif; color: #111827; font-size: 9.5pt; line-height: 1.4; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
.trd-doc.trd-pdf { width: ${PDF_WIDTH_PX}px; padding: 4px 2px; }
.trd-doc .trd-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.trd-doc .trd-r { text-align: right; }
.trd-doc .trd-c { text-align: center; }

.trd-doc .trd-masthead { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 12px; border-bottom: 3px solid #235347; }
.trd-doc .trd-brand { display: flex; gap: 14px; align-items: flex-start; }
.trd-doc .trd-logo { width: 64px; height: 64px; object-fit: contain; }
.trd-doc .trd-monogram { width: 64px; height: 64px; background: #235347; color: #FFFFFF; font-size: 26pt; font-weight: 600; display: flex; align-items: center; justify-content: center; border-radius: 8px; }
.trd-doc .trd-biz { font-size: 15pt; font-weight: 700; color: #111827; }
.trd-doc .trd-store { font-size: 10.5pt; font-weight: 600; color: #235347; margin-top: 1px; }
.trd-doc .trd-contact { font-size: 8.5pt; color: #4B5563; margin-top: 3px; }
.trd-doc .trd-title-block { text-align: right; }
.trd-doc .trd-title { font-size: 17pt; font-weight: 700; letter-spacing: 0.01em; color: #111827; }
.trd-doc .trd-ref { font-size: 9pt; color: #4B5563; margin-top: 3px; }
.trd-doc .trd-badge { display: inline-block; margin-top: 6px; padding: 2px 8px; border: 1px solid #235347; color: #235347; font-size: 8pt; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; border-radius: 4px; }
.trd-doc .trd-badge-open { border-color: #B8843A; color: #B8843A; }

.trd-doc .trd-details { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 14px; border: 1px solid #D1D5DB; border-radius: 6px; }
.trd-doc .trd-detail { padding: 8px 10px; border-inline-start: 1px solid #E5E7EB; }
.trd-doc .trd-detail:first-child { border-inline-start: none; }
.trd-doc .trd-label { font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #6B7280; }
.trd-doc .trd-value { font-size: 9.5pt; font-weight: 600; color: #111827; margin-top: 2px; }

.trd-doc .trd-section { margin-top: 18px; break-inside: avoid; page-break-inside: avoid; }
.trd-doc .trd-h2 { font-size: 10pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #235347; margin: 0 0 6px 0; }
.trd-doc .trd-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 18px; }
.trd-doc .trd-cols .trd-section { margin-top: 0; }

.trd-doc table { width: 100%; border-collapse: collapse; }
.trd-doc .trd-kv td { padding: 4px 0; border-block-end: 1px solid #F0F1F3; }
.trd-doc .trd-kv td.trd-num { text-align: right; }
.trd-doc .trd-kv tr.trd-sub td { color: #4B5563; }
.trd-doc .trd-kv tr.trd-total td { font-weight: 700; font-size: 10.5pt; border-block-start: 1.5px solid #111827; border-block-end: none; padding-top: 6px; }
.trd-doc .trd-kv tr.trd-spaced td { padding-top: 8px; }
.trd-doc .trd-gap { margin-top: 14px; }
.trd-doc .trd-flow { break-inside: auto; page-break-inside: auto; }
.trd-doc .trd-muted { color: #6B7280; font-size: 8.5pt; }
.trd-doc .trd-pos { color: #15803D; font-weight: 700; }
.trd-doc .trd-neg { color: #B91C1C; font-weight: 700; }

.trd-doc .trd-list thead { display: table-header-group; }
.trd-doc .trd-list tfoot { display: table-row-group; }
.trd-doc .trd-list th { font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #FFFFFF; padding: 5px 8px; text-align: start; }
.trd-doc .trd-list thead tr { background: #235347; }
.trd-doc .trd-list th.trd-r { text-align: right; }
.trd-doc .trd-list td { padding: 4px 8px; border-block-end: 1px solid #E5E7EB; vertical-align: top; }
.trd-doc .trd-list tbody tr:nth-child(even) td { background: #F7F8F8; }
.trd-doc .trd-list tr { break-inside: avoid; page-break-inside: avoid; }
.trd-doc .trd-list tfoot td { font-weight: 700; border-block-start: 1.5px solid #111827; border-block-end: none; padding-top: 6px; }
.trd-doc .trd-mono { font-family: 'SF Mono', Menlo, Consolas, monospace; font-size: 8.5pt; }
.trd-doc .trd-refund td { color: #B91C1C; }
.trd-doc .trd-tag { font-size: 7pt; font-weight: 700; letter-spacing: 0.05em; border: 1px solid #B91C1C; padding: 0 3px; margin-inline-start: 4px; border-radius: 3px; }
.trd-doc .trd-empty { color: #6B7280; font-style: italic; padding: 8px 0; }

.trd-doc .trd-signoff { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; margin-top: 36px; break-inside: avoid; page-break-inside: avoid; }
.trd-doc .trd-sign-line { border-block-start: 1px solid #111827; margin-top: 34px; padding-top: 4px; font-size: 8.5pt; color: #374151; display: flex; justify-content: space-between; }

.trd-doc .trd-foot { margin-top: 24px; padding-top: 8px; border-block-start: 1px solid #D1D5DB; font-size: 8pt; color: #6B7280; display: flex; justify-content: space-between; }
`;

export function TillReportDocument({ data, store, tenantName, tenantLogo, printedBy, currency, locale, timeZone, mode = 'print', generatedAt }: Props) {
    const isPdf = mode === 'pdf';
    const [logoFailed, setLogoFailed] = useState(false);
    const { session, summary } = data;
    const transactions: any[] = data.transactions || data.sales || [];
    const cashTransactions: any[] = data.cashTransactions || [];

    const money = (v: any) => formatCurrency(v, currency, locale);
    const dt = (v: any, opts: Intl.DateTimeFormatOptions) =>
        v ? new Date(v).toLocaleString(locale || undefined, { ...opts, timeZone }) : '—';
    const dateTime = (v: any) => dt(v, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const time = (v: any) => dt(v, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    // Same precedence as the printed receipt (ReceiptTemplate).
    const rawLogo = tenantLogo || store?.logoUrl || '';
    const logoSrc = rawLogo ? (rawLogo.startsWith('http') ? rawLogo : `${API_URL}${rawLogo}`) : '';
    const bizName = tenantName || store?.name || 'RetailCraft';
    const storeName = store?.name && store.name !== bizName ? store.name : '';
    const contact = [store?.address, store?.phone, store?.email, store?.website].filter(Boolean).join('  ·  ');

    const isClosed = session.status === 'CLOSED';
    const durationMins = session.openedAt && session.closedAt
        ? Math.max(0, Math.round((new Date(session.closedAt).getTime() - new Date(session.openedAt).getTime()) / 60000))
        : null;
    const duration = durationMins === null ? '' : `${Math.floor(durationMins / 60)}h ${String(durationMins % 60).padStart(2, '0')}m`;

    const sales = transactions.filter(t => t.type !== 'RETURN');
    const refunds = transactions.filter(t => t.type === 'RETURN');
    const itemCount = sales.reduce((n, t) => n + (t.items?.length || 0), 0);
    const listTotal = transactions.reduce((n, t) => n + Number(t.total || 0), 0);
    const variance = Number(summary.variance || 0);
    const payments = Object.entries(summary.paymentsByMethod || {}) as [string, number][];
    const paymentsTotal = payments.reduce((n, [, a]) => n + Number(a || 0), 0);
    const avgSale = sales.length ? Number(summary.totalSalesValue || 0) / sales.length : 0;

    return (
        <div id={isPdf ? TILL_REPORT_PDF_ID : 'till-report-print'} className={`trd-doc ${isPdf ? 'trd-pdf' : ''}`} aria-hidden="true">
            {!isPdf && <style dangerouslySetInnerHTML={{ __html: STYLES }} />}

            {/* Masthead */}
            <div className="trd-masthead">
                <div className="trd-brand">
                    {logoSrc && !logoFailed ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img className="trd-logo" src={logoSrc} alt="" onError={() => setLogoFailed(true)} />
                    ) : (
                        <div className="trd-monogram">{bizName.charAt(0).toUpperCase()}</div>
                    )}
                    <div>
                        <div className="trd-biz">{bizName}</div>
                        {storeName && <div className="trd-store">{storeName}</div>}
                        {contact && <div className="trd-contact">{contact}</div>}
                    </div>
                </div>
                <div className="trd-title-block">
                    <div className="trd-title">Till Session Report</div>
                    <div className="trd-ref">{session.till?.name || 'Till'} · Session {receiptNumber(session.id)}</div>
                    <div className={`trd-badge ${isClosed ? '' : 'trd-badge-open'}`}>{isClosed ? 'Closed' : 'Open — interim'}</div>
                </div>
            </div>

            {/* Session details */}
            <div className="trd-details">
                <div className="trd-detail">
                    <div className="trd-label">Cashier</div>
                    <div className="trd-value">{session.user?.name || 'Unknown'}</div>
                </div>
                <div className="trd-detail">
                    <div className="trd-label">Opened</div>
                    <div className="trd-value">{dateTime(session.openedAt)}</div>
                </div>
                <div className="trd-detail">
                    <div className="trd-label">Closed</div>
                    <div className="trd-value">{session.closedAt ? dateTime(session.closedAt) : 'Still open'}</div>
                </div>
                <div className="trd-detail">
                    <div className="trd-label">Duration</div>
                    <div className="trd-value">{duration || '—'}</div>
                </div>
            </div>

            {/* Summary */}
            <div className="trd-cols">
                <div className="trd-section">
                    <h2 className="trd-h2">Cash Reconciliation</h2>
                    <table className="trd-kv">
                        <tbody>
                            <tr><td>Opening float</td><td className="trd-num">{money(summary.openingFloat)}</td></tr>
                            <tr className="trd-sub"><td>+ Cash in</td><td className="trd-num">{money(summary.cashIn)}</td></tr>
                            <tr className="trd-sub"><td>+ Cash sales collected</td><td className="trd-num">{money(summary.paymentsByMethod?.['CASH'] || 0)}</td></tr>
                            <tr className="trd-sub"><td>− Change given</td><td className="trd-num">{money(summary.totalChangeGiven)}</td></tr>
                            <tr className="trd-sub"><td>− Cash out</td><td className="trd-num">{money(summary.cashOut)}</td></tr>
                            <tr className="trd-total"><td>Expected cash in drawer</td><td className="trd-num">{money(summary.closingBalance)}</td></tr>
                            {isClosed && (
                                <>
                                    <tr className="trd-spaced"><td>Actual count</td><td className="trd-num">{money(summary.actualClosingCash)}</td></tr>
                                    <tr>
                                        <td className={variance < 0 ? 'trd-neg' : variance > 0 ? 'trd-pos' : ''}>
                                            Variance {variance < 0 ? '(short)' : variance > 0 ? '(over)' : '(balanced)'}
                                        </td>
                                        <td className={`trd-num ${variance < 0 ? 'trd-neg' : variance > 0 ? 'trd-pos' : ''}`}>
                                            {variance > 0 ? '+' : ''}{money(variance)}
                                        </td>
                                    </tr>
                                </>
                            )}
                        </tbody>
                    </table>
                </div>

                <div className="trd-section">
                    <h2 className="trd-h2">Sales Summary</h2>
                    <table className="trd-kv">
                        <tbody>
                            <tr><td>Gross sales ({sales.length} sale{sales.length === 1 ? '' : 's'})</td><td className="trd-num">{money(summary.totalSalesValue)}</td></tr>
                            <tr className="trd-sub"><td>− Returns ({refunds.length})</td><td className="trd-num">{money(summary.totalReturnsValue || 0)}</td></tr>
                            <tr className="trd-total"><td>Net sales</td><td className="trd-num">{money(summary.netSalesValue ?? summary.totalSalesValue)}</td></tr>
                            <tr className="trd-spaced trd-sub"><td>Average sale</td><td className="trd-num">{money(avgSale)}</td></tr>
                            <tr className="trd-sub"><td>Line items sold</td><td className="trd-num">{itemCount}</td></tr>
                        </tbody>
                    </table>

                    <table className="trd-kv trd-gap">
                        <tbody>
                            <tr className="trd-sub"><td className="trd-label">Payments received</td><td className="trd-num trd-label">Amount</td></tr>
                            {payments.length === 0 && <tr><td className="trd-empty">No payments</td><td /></tr>}
                            {payments.map(([method, amount]) => (
                                <tr key={method}>
                                    <td>{methodLabel(method)} <span className="trd-muted">— {paymentsTotal > 0 ? ((Number(amount) / paymentsTotal) * 100).toFixed(1) : '0.0'}%</span></td>
                                    <td className="trd-num">{money(amount)}</td>
                                </tr>
                            ))}
                            {payments.length > 1 && (
                                <tr className="trd-total"><td>Total received</td><td className="trd-num">{money(paymentsTotal)}</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Cash movements */}
            {cashTransactions.length > 0 && (
                <div className="trd-section">
                    <h2 className="trd-h2">Cash Movements</h2>
                    <table className="trd-list">
                        <thead>
                            <tr><th>Time</th><th>Type</th><th>Reason</th><th className="trd-r">Amount</th></tr>
                        </thead>
                        <tbody>
                            {cashTransactions.map((c: any) => (
                                <tr key={c.id}>
                                    <td className="trd-num">{time(c.createdAt)}</td>
                                    <td>{c.type === 'CASH_OUT' ? 'Cash out' : 'Cash in'}</td>
                                    <td>{[c.reason, c.description].filter(Boolean).join(' — ') || '—'}</td>
                                    <td className="trd-num trd-r">{c.type === 'CASH_OUT' ? '−' : '+'}{money(c.amount)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Transactions — allowed to run across pages; the header row repeats. */}
            <div className="trd-section trd-flow">
                <h2 className="trd-h2">Transaction History</h2>
                {transactions.length === 0 ? (
                    <div className="trd-empty">No transactions in this session.</div>
                ) : (
                    <table className="trd-list">
                        <thead>
                            <tr>
                                <th className="trd-r">#</th>
                                <th>Time</th>
                                <th>Receipt</th>
                                <th className="trd-r">Items</th>
                                <th>Payment</th>
                                <th className="trd-r">Amount</th>
                            </tr>
                        </thead>
                        <tbody>
                            {transactions.map((tx: any, i: number) => (
                                <tr key={tx.id} className={tx.type === 'RETURN' ? 'trd-refund' : ''}>
                                    <td className="trd-num trd-r">{transactions.length - i}</td>
                                    <td className="trd-num">{time(tx.createdAt)}</td>
                                    <td className="trd-mono">
                                        {receiptNumber(tx.id)}
                                        {tx.type === 'RETURN' && <span className="trd-tag">REFUND</span>}
                                    </td>
                                    <td className="trd-num trd-r">{tx.items?.length || 0}</td>
                                    <td>{(tx.payments || []).map((p: any) => methodLabel(p.method)).join(' + ')}</td>
                                    <td className="trd-num trd-r">{money(tx.total)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr>
                                <td colSpan={3}>{transactions.length} transaction{transactions.length === 1 ? '' : 's'}</td>
                                <td className="trd-num trd-r">{itemCount}</td>
                                <td />
                                <td className="trd-num trd-r">{money(listTotal)}</td>
                            </tr>
                        </tfoot>
                    </table>
                )}
            </div>

            {/* Sign-off */}
            <div className="trd-signoff">
                <div>
                    <div className="trd-label">Counted by (cashier)</div>
                    <div className="trd-sign-line"><span>{session.user?.name || 'Name'} — signature</span><span>Date</span></div>
                </div>
                <div>
                    <div className="trd-label">Verified by (supervisor)</div>
                    <div className="trd-sign-line"><span>Name &amp; signature</span><span>Date</span></div>
                </div>
            </div>

            <div className="trd-foot">
                <span>Generated by RetailCraft{printedBy ? ` · ${isPdf ? 'Downloaded' : 'Printed'} by ${printedBy}` : ''}</span>
                <span>{dateTime(generatedAt || new Date())}</span>
            </div>
        </div>
    );
}
