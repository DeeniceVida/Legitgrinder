import React, { useEffect, useMemo, useState } from 'react';
import { BellRinging, CheckCircle, Receipt } from '@phosphor-icons/react';
import { Invoice } from '../types';
import { collectedKES, outstandingKES } from '../utils/invoiceMoney';
import { unseenSales, whenItSold, paidInFull, tabTitle } from '../utils/newSales';

const SEEN_KEY = 'lg.salesSeenAt';
const money = (n: number) => `KES ${Math.round(n).toLocaleString()}`;

/**
 * Tells him the moment somebody has bought and paid, so he is not reading
 * Paystack texts and emails to find out. Sits above every tab.
 *
 * "Seen" is kept in this browser, not the database — it is his own read
 * marker, and it should not follow him onto a customer's screen or need a
 * migration to work.
 */
const NewSalesAlert: React.FC<{ invoices: Invoice[] }> = ({ invoices }) => {
    const [seenAt, setSeenAt] = useState<string | null>(() => {
        try {
            const kept = localStorage.getItem(SEEN_KEY);
            if (kept) return kept;
            // First time on this browser: start three days back rather than at
            // the beginning of time, or he would be met by every Paystack sale
            // he has ever made. Three days is enough to show him it works.
            const start = new Date(Date.now() - 3 * 864e5).toISOString();
            localStorage.setItem(SEEN_KEY, start);
            return start;
        } catch {
            return new Date(Date.now() - 3 * 864e5).toISOString();
        }
    });

    const fresh = useMemo(() => unseenSales(invoices, seenAt), [invoices, seenAt]);

    // So it reaches him even when the dashboard is in a tab he isn't looking at.
    useEffect(() => {
        const was = document.title;
        document.title = tabTitle(fresh.length);
        return () => { document.title = was; };
    }, [fresh.length]);

    const markSeen = () => {
        const now = new Date().toISOString();
        try { localStorage.setItem(SEEN_KEY, now); } catch { /* private mode — the alert just stays */ }
        setSeenAt(now);
    };

    if (fresh.length === 0) return null;

    const total = fresh.reduce((sum, inv) => sum + collectedKES(inv), 0);

    return (
        <div className="mb-6 rounded-3xl overflow-hidden shadow-2xl border-2 border-emerald-500 animate-in fade-in slide-in-from-top-2 duration-500">
            <div className="bg-emerald-600 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-white/20">
                        <BellRinging className="w-5 h-5 text-white" weight="fill" />
                        <span className="absolute inset-0 rounded-full bg-white/30 animate-ping" />
                    </span>
                    <div>
                        <p className="text-white text-[13px] font-black uppercase tracking-widest leading-none">
                            {fresh.length === 1 ? 'Somebody just bought' : `${fresh.length} new sales`}
                        </p>
                        <p className="text-emerald-50 text-[11px] font-bold mt-1">
                            {money(total)} paid in — you do not need to check Paystack
                        </p>
                    </div>
                </div>
                <button
                    onClick={markSeen}
                    className="px-5 py-2.5 rounded-xl bg-white text-emerald-700 text-[10px] font-black uppercase tracking-widest hover:bg-emerald-50 transition-colors flex items-center gap-2"
                >
                    <CheckCircle className="w-4 h-4" weight="fill" /> Got it
                </button>
            </div>

            <div className="bg-white divide-y divide-emerald-50">
                {fresh.map(inv => {
                    const full = paidInFull(inv);
                    const owing = outstandingKES(inv);
                    return (
                        <div key={inv.id} className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-[13px] font-black text-gray-900 truncate">{inv.productName}</p>
                                <p className="text-[11px] font-bold text-gray-400 mt-1">
                                    {inv.quantity && inv.quantity > 1 ? `${inv.quantity} of them · ` : ''}
                                    {whenItSold(inv)}
                                    {inv.clientName && inv.clientName !== 'Website customer' ? ` · ${inv.clientName}` : ''}
                                </p>
                            </div>
                            <div className="flex items-center gap-4 shrink-0">
                                <div className="text-right">
                                    <p className="text-[15px] font-black text-emerald-600 leading-none">{money(collectedKES(inv))}</p>
                                    <p className={`text-[9px] font-black uppercase tracking-widest mt-1.5 ${full ? 'text-emerald-500' : 'text-amber-500'}`}>
                                        {full ? 'Paid in full' : `Deposit · ${money(owing)} still owing`}
                                    </p>
                                </div>
                                <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-50 text-gray-400 text-[9px] font-black uppercase tracking-widest">
                                    <Receipt className="w-3.5 h-3.5" /> {inv.invoiceNumber}
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className="bg-emerald-50 px-6 py-3">
                <p className="text-[10px] font-bold text-emerald-700">
                    Already recorded, counted in Reports, and any stock taken off. Send the receipt from Receipts.
                </p>
            </div>
        </div>
    );
};

export default NewSalesAlert;
