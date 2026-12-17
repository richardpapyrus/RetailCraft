"use client";

import { formatCurrency, useAuth } from '@/lib/useAuth';
import { receiptNumber, businessTimeZone } from '@/lib/format';
import { api } from '@/lib/api';
import { useRef, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import toast from 'react-hot-toast';
import { TillReportDocument, TillReportStore, methodLabel, TILL_REPORT_PDF_ID, TILL_REPORT_PDF_MARGIN_MM } from './TillReportDocument';

interface TillReportProps {
    data: any;
    onClose: () => void;
}

export function TillReport({ data, onClose }: TillReportProps) {
    const componentRef = useRef<HTMLDivElement>(null);
    const { user } = useAuth();
    const { session, summary, transactions } = data;
    // Fallback if backend hasn't updated yet or old data format
    const displayTransactions = transactions || data.sales || [];
    const [mounted, setMounted] = useState(false);
    const timeZone = businessTimeZone(user?.currency, user?.locale);
    const fmtDateTime = (v: any) => new Date(v).toLocaleString(user?.locale || undefined, { timeZone });
    const fmtTime = (v: any) => new Date(v).toLocaleTimeString(user?.locale || undefined, { timeZone });

    // The printout carries the letterhead of the branch the till belongs to,
    // not the viewer's own branch (same rule as reprinted receipts).
    const sessionStoreId: string | undefined = session?.till?.storeId;
    const viewerStore: any = user?.store;
    const [store, setStore] = useState<TillReportStore | null>(
        sessionStoreId && viewerStore?.id === sessionStoreId ? viewerStore : null,
    );
    const [storeLoading, setStoreLoading] = useState(!!sessionStoreId);

    useEffect(() => {
        if (!sessionStoreId) { setStoreLoading(false); return; }
        let cancelled = false;
        setStoreLoading(true);
        api.stores.list(sessionStoreId)
            .then((res: any) => {
                if (cancelled) return;
                const match = Array.isArray(res) ? res.find((s: any) => s.id === sessionStoreId) : null;
                if (match) setStore(match);
            })
            .catch(() => { /* print without address rather than block the report */ })
            .finally(() => { if (!cancelled) setStoreLoading(false); });
        return () => { cancelled = true; };
    }, [sessionStoreId]);

    useEffect(() => {
        setMounted(true);
        // Lock body scroll
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = 'unset';
            // Cleanup stray iframes if any
            document.querySelectorAll('iframe').forEach(f => {
                if (f.style.top === '-10000px') f.remove();
            });
        };
    }, []);

    const handlePrint = () => {
        window.print();
    };

    const [downloading, setDownloading] = useState(false);
    const [pdfStamp, setPdfStamp] = useState<Date>(() => new Date());

    const handleDownload = async () => {
        const el = document.getElementById(TILL_REPORT_PDF_ID);
        if (!el || downloading) return;
        setDownloading(true);
        // Stamp the document with the moment of download, and let it re-render before capture.
        setPdfStamp(new Date());
        await new Promise(resolve => setTimeout(resolve, 50));
        try {
            // Client-only library, loaded on demand (same approach as the EOD and audit PDFs).
            const html2pdf = (await import('html2pdf.js')).default;
            const slug = (v: string) => v.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
            const day = session.openedAt
                ? new Date(session.openedAt).toLocaleDateString('en-CA', { timeZone }) // YYYY-MM-DD
                : 'session';
            const filename = ['Till-Session', store?.name && slug(store.name), session.till?.name && slug(session.till.name), day, receiptNumber(session.id).slice(1)]
                .filter(Boolean).join('-') + '.pdf';
            await html2pdf()
                .set({
                    margin: TILL_REPORT_PDF_MARGIN_MM,
                    filename,
                    image: { type: 'jpeg', quality: 0.95 },
                    html2canvas: { scale: 2, useCORS: true, backgroundColor: '#FFFFFF' },
                    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
                    pagebreak: { mode: ['css', 'legacy'], avoid: 'tr' },
                })
                .from(el)
                .toPdf()
                .get('pdf')
                .then((pdf: any) => {
                    // Same "Page X of Y" footer the printed copy gets from @page.
                    const pages = pdf.internal.getNumberOfPages();
                    const w = pdf.internal.pageSize.getWidth();
                    const h = pdf.internal.pageSize.getHeight();
                    pdf.setFontSize(8);
                    pdf.setTextColor(107, 114, 128);
                    for (let i = 1; i <= pages; i++) {
                        pdf.setPage(i);
                        pdf.text(`Page ${i} of ${pages}`, w - TILL_REPORT_PDF_MARGIN_MM[1], h - 6, { align: 'right' });
                    }
                })
                .save();
        } catch (err) {
            console.error('Till report PDF failed', err);
            toast.error('Could not generate the PDF. Use Print and choose "Save as PDF" instead.');
        } finally {
            setDownloading(false);
        }
    };

    if (!mounted) return null;

    return (
        <>
        {createPortal(
            <TillReportDocument
                data={data}
                store={store}
                tenantName={user?.tenantName}
                tenantLogo={user?.tenantLogo}
                printedBy={user?.name}
                currency={user?.currency}
                locale={user?.locale}
                timeZone={timeZone}
            />,
            document.body,
        )}
        {createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" id="till-report-portal">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col print-content">
                <div className="p-4 border-b flex justify-between items-center bg-gray-50 rounded-t-2xl no-print">
                    <h3 className="text-xl font-bold">Session Report</h3>
                    <div className="flex gap-2">
                        <button
                            onClick={handleDownload}
                            disabled={storeLoading || downloading}
                            className="disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 font-medium"
                        >
                            <Download size={16} /> {downloading ? 'Generating PDF…' : 'Download PDF'}
                        </button>
                        <button
                            onClick={handlePrint}
                            disabled={storeLoading}
                            className="disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 px-4 py-2 bg-brand-600 text-white rounded-lg hover:bg-brand-700 font-medium"
                        >
                            <Printer size={16} /> Print
                        </button>
                        <button onClick={onClose} className="text-gray-400 hover:text-black font-bold p-2">✕</button>
                    </div>
                </div>

                {/* Source for the PDF download: rendered out of sight at the PDF's
                    printable width; html2pdf captures a clone of it. */}
                <div aria-hidden className="no-print" style={{ height: 0, overflow: 'hidden' }}>
                    <TillReportDocument
                        mode="pdf"
                        data={data}
                        store={store}
                        tenantName={user?.tenantName}
                        tenantLogo={user?.tenantLogo}
                        printedBy={user?.name}
                        currency={user?.currency}
                        locale={user?.locale}
                        timeZone={timeZone}
                        generatedAt={pdfStamp}
                    />
                </div>

                {/* Added report-body class for specific targeting */}
                <div className="flex-1 overflow-auto p-8 bg-white report-body" ref={componentRef}>
                    {/* Print Header */}
                    <div className="text-center mb-8">
                        <h1 className="text-2xl font-bold mb-1">Till Session Report</h1>
                        <div className="text-sm text-gray-500">
                            {fmtDateTime(session.openedAt)} — {session.closedAt ? fmtDateTime(session.closedAt) : 'Active'}
                        </div>
                        <div className="mt-2 text-sm font-medium">
                            {store?.name || 'Store'} · {session.till?.name || 'Till'} | User: {session.user?.name || 'Unknown'}
                        </div>
                    </div>

                    {/* Summary Cards */}
                    <div className="grid grid-cols-2 gap-6 mb-8">
                        <div className="p-4 bg-gray-50 rounded-xl border border-gray-100">
                            <h4 className="text-xs font-bold uppercase text-gray-400 mb-2">Cash Handling</h4>
                            <div className="flex justify-between text-sm mb-1">
                                <span>Opening Float</span>
                                <span className="font-mono">{formatCurrency(summary.openingFloat, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="flex justify-between text-sm mb-1 text-green-600">
                                <span>+ Cash In</span>
                                <span className="font-mono">{formatCurrency(summary.cashIn, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="flex justify-between text-sm mb-1 text-blue-600">
                                <span>+ Cash Sales Collected</span>
                                <span className="font-mono">{formatCurrency(summary.paymentsByMethod?.['CASH'] || 0, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="flex justify-between text-sm mb-1 text-orange-600">
                                <span>- Change Given</span>
                                <span className="font-mono">{formatCurrency(summary.totalChangeGiven, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="flex justify-between text-sm mb-1 text-red-600">
                                <span>- Cash Out</span>
                                <span className="font-mono">{formatCurrency(summary.cashOut, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="border-t border-gray-200 mt-2 pt-2 flex justify-between font-bold">
                                <span>Expected Cash</span>
                                <span className="font-mono">{formatCurrency(summary.closingBalance, user?.currency, user?.locale)}</span>
                            </div>
                            {session.status === 'CLOSED' && (
                                <>
                                    <div className="flex justify-between text-sm mt-1">
                                        <span>Actual Count</span>
                                        <span className="font-mono">{formatCurrency(summary.actualClosingCash, user?.currency, user?.locale)}</span>
                                    </div>
                                    <div className={`flex justify-between text-sm mt-1 font-bold ${summary.variance < 0 ? 'text-red-600' : 'text-green-600'}`}>
                                        <span>Variance</span>
                                        <span className="font-mono">{summary.variance > 0 ? '+' : ''}{formatCurrency(summary.variance, user?.currency, user?.locale)}</span>
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="p-4 bg-gray-50 rounded-xl border border-gray-100">
                            <h4 className="text-xs font-bold uppercase text-gray-400 mb-2">Sales Summary</h4>
                            <div className="flex justify-between text-sm mb-1">
                                <span>Gross Sales Total</span>
                                <span className="font-mono">{formatCurrency(summary.totalSalesValue, user?.currency, user?.locale)}</span>
                            </div>
                            {summary.totalReturnsValue > 0 && (
                                <div className="flex justify-between text-sm mb-1 text-red-600">
                                    <span>- Returns</span>
                                    <span className="font-mono">{formatCurrency(summary.totalReturnsValue, user?.currency, user?.locale)}</span>
                                </div>
                            )}
                            <div className="border-t border-gray-200 mt-2 pt-2 flex justify-between font-bold">
                                <span>Net Sales Total</span>
                                <span className="font-mono">{formatCurrency(summary.netSalesValue ?? summary.totalSalesValue, user?.currency, user?.locale)}</span>
                            </div>

                            <div className="mt-4">
                                <h5 className="text-xs font-bold text-gray-500 mb-1">Payment Methods</h5>
                                {Object.entries(summary.paymentsByMethod || {}).map(([method, amount]: [string, any]) => (
                                    <div key={method} className="flex justify-between text-sm mb-1">
                                        <span>{methodLabel(method)}</span>
                                        <span className="font-mono">{formatCurrency(amount, user?.currency, user?.locale)}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Sales List */}
                    <h3 className="text-lg font-bold mb-4">Transaction History</h3>
                    <table className="w-full text-left text-sm mb-8">
                        <thead>
                            <tr className="border-b border-gray-200 text-gray-500 text-xs uppercase">
                                <th className="py-2">Time</th>
                                <th className="py-2">Receipt</th>
                                <th className="py-2 text-right">Items</th>
                                <th className="py-2 text-right">Total</th>
                                <th className="py-2 text-right">Payment</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {displayTransactions.map((tx: any) => (
                                <tr key={tx.id} className={tx.type === 'RETURN' ? 'bg-red-50/50' : ''}>
                                    <td className="py-2 text-gray-600">{fmtTime(tx.createdAt)}</td>
                                    <td className="py-2 font-mono text-xs">
                                        {receiptNumber(tx.id)}
                                        {tx.type === 'RETURN' && <span className="ml-2 text-[10px] bg-red-100 text-red-700 px-1 py-0.5 rounded">REFUND</span>}
                                    </td>
                                    <td className="py-2 text-right">{tx.items?.length || 0}</td>
                                    <td className={`py-2 text-right font-medium ${tx.type === 'RETURN' ? 'text-red-600' : ''}`}>
                                        {formatCurrency(tx.total, user?.currency, user?.locale)}
                                    </td>
                                    <td className="py-2 text-right text-gray-500">
                                        {tx.payments?.map((p: any) => methodLabel(p.method)).join(', ') || ''}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <div className="text-center text-xs text-gray-400 mt-8">
                        Generated by RetailCraft on {new Date().toLocaleString()}
                    </div>
                </div>
            </div>
        </div>,
        document.body
        )}
        </>
    );
}
