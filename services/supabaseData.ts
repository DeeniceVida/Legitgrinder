
import { supabase } from '../lib/supabase';
import { logSentEmail } from './sentEmails';
import { adminAuthHeader, SESSION_EXPIRED } from './adminAuth';
import { SHOP_SALE_NOTE } from '../utils/shopSale';
import { PricelistItem, Product, Availability, Client, Consultation, ConsultationStatus, BlogPost, FAQItem, Invoice, OrderStatus, SourcingRequest, EBook, PaymentStatus } from '../types';

/**
 * Atomically deduct purchased pieces from a product's stock after a successful
 * website payment. Uses the `decrement_product_stock` SECURITY DEFINER function
 * (see add_stock_deduction.sql) because RLS correctly blocks direct guest writes.
 * Returns the new stock count, or null if the RPC failed / isn't installed yet.
 */
/**
 * Deduct pieces from ONE variant's stock (and the product total) after payment.
 * Uses decrement_variant_stock (see add_variant_stock_deduction.sql).
 * Returns the updated variants array, or null on failure.
 */
export const decrementVariantStock = async (
    productId: string,
    variantType: string,
    variantName: string,
    qty: number
): Promise<any[] | null> => {
    try {
        const { data, error } = await supabase.rpc('decrement_variant_stock', {
            p_product_id: productId,
            p_variant_type: variantType,
            p_variant_name: variantName,
            p_qty: qty
        });
        if (error) {
            console.error('Variant stock deduction failed:', error.message);
            return null;
        }
        return Array.isArray(data) ? data : null;
    } catch (e) {
        console.error('Variant stock deduction error:', e);
        return null;
    }
};

/**
 * Send a branded invoice/receipt email via the /api/send-email Cloudflare
 * Pages Function (which calls Resend server-side). Only works on the deployed
 * site (Pages Functions don't run under local Vite). Non-blocking best-effort.
 */
export interface InvoiceEmailPayload {
    to: string;
    kind: 'receipt' | 'invoice';
    invoiceNumber: string;
    clientName: string;
    productName?: string;
    items?: { name: string; quantity?: number; priceKES?: number }[];
    currency?: string;
    totalKES: number;
    amountPaidKES?: number;
    balanceKES?: number;
    reference?: string;
    payUrl?: string;
    trackUrl?: string;
    /** Where it is going, or any condition of the sale. Printed on both the email and the PDF. */
    deliveryNote?: string;
    attachment?: { filename: string; content: string };
}

/**
 * DASHBOARD ONLY: send any invoice or receipt, to anyone, with a PDF. The
 * function refuses this unless the admin's sign-in token comes with it — so a
 * stranger can't send a genuine-looking invoice in your name.
 * Public pages use sendPaymentReceipt below instead.
 */
export const sendInvoiceEmail = async (
    payload: InvoiceEmailPayload,
): Promise<{ success: boolean; error?: string }> => {
    const log = (status: 'sent' | 'failed', error?: string) => logSentEmail({
        kind: payload.kind === 'receipt' ? 'receipt' : 'invoice',
        recipient: payload.to,
        subject: `${payload.kind === 'receipt' ? 'Payment Receipt' : 'Your Invoice'} · ${payload.invoiceNumber}`,
        status, error, reference: payload.invoiceNumber,
    });
    try {
        const auth = await adminAuthHeader();
        if (!auth) {
            log('failed', SESSION_EXPIRED);
            return { success: false, error: SESSION_EXPIRED };
        }
        const res = await fetch('/api/send-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...auth },
            body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            console.error('sendInvoiceEmail failed:', data?.error);
            log('failed', data?.error);
            return { success: false, error: data?.error };
        }
        log('sent');
        return { success: true };
    } catch (e: any) {
        console.error('sendInvoiceEmail error:', e);
        log('failed', e.message);
        return { success: false, error: e.message };
    }
};

/**
 * PUBLIC PAGES: email the customer the receipt for a payment they just made.
 *
 * Sends only which order and which payment. The server looks the order up and
 * builds the receipt from what is STORED — name, amounts, email address — and
 * only if that payment reference is on that order. One receipt per payment;
 * no PDF on this path (a page could forge one). Call it AFTER the payment is
 * recorded, or the reference won't be on the order yet.
 *
 * @param logTo The address the buyer typed, for the sent-email log only.
 * @param keepalive Let the request finish after the page navigates away. The
 * shop hands the browser to WhatsApp the instant payment succeeds, which
 * aborts any request still in flight — including the buyer's own receipt.
 */
export const sendPaymentReceipt = async (
    req: { source: 'invoice' | 'group'; number: string; reference: string },
    logTo: string,
    keepalive = false,
): Promise<{ success: boolean; error?: string }> => {
    const log = (status: 'sent' | 'failed', error?: string) => logSentEmail({
        kind: 'receipt',
        recipient: logTo,
        subject: `Payment Receipt · ${req.number}`,
        status, error, reference: req.number,
    });
    try {
        const res = await fetch('/api/send-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: req.source, number: req.number, reference: req.reference }),
            keepalive,
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            console.error('sendPaymentReceipt failed:', data?.error);
            log('failed', data?.error);
            return { success: false, error: data?.error };
        }
        log('sent');
        return { success: true };
    } catch (e: any) {
        console.error('sendPaymentReceipt error:', e);
        log('failed', e.message);
        return { success: false, error: e.message };
    }
};

/**
 * Record a pay-link payment (deposit or full) against an invoice via the
 * record_invoice_payment RPC (see add_invoice_payment.sql). Returns the new
 * payment state (status, balance) or null on failure.
 */
export const recordInvoicePayment = async (
    invoiceNumber: string,
    amountKES: number,
    reference: string,
    email?: string
): Promise<{ paymentStatus: string; balanceKES: number; isPaid: boolean } | null> => {
    try {
        const { data, error } = await supabase.rpc('record_invoice_payment', {
            p_invoice_number: invoiceNumber,
            p_amount_kes: Math.round(amountKES),
            p_reference: reference,
            p_email: email || null
        });
        if (error || !data?.success) {
            console.error('record_invoice_payment failed:', error?.message || data?.error);
            return null;
        }
        return { paymentStatus: data.payment_status, balanceKES: data.balance_kes, isPaid: data.is_paid };
    } catch (e) {
        console.error('record_invoice_payment error:', e);
        return null;
    }
};

export const decrementProductStock = async (productId: string, qty: number): Promise<number | null> => {
    try {
        const { data, error } = await supabase.rpc('decrement_product_stock', {
            p_product_id: productId,
            p_qty: qty
        });
        if (error) {
            console.error('Stock deduction failed:', error.message);
            return null;
        }
        return typeof data === 'number' ? data : null;
    } catch (e) {
        console.error('Stock deduction error:', e);
        return null;
    }
};

export const fetchPricelistData = async (): Promise<PricelistItem[]> => {
    try {
        // High Reliability Fetch: Get models and variants separately to bypass schema cache issues
        const { data: models, error: mError } = await supabase
            .from('pricelist_models')
            .select('*')
            .order('name');

        const { data: variants, error: vError } = await supabase
            .from('pricelist_variants')
            .select('*');

        if (mError) {
            console.error('❌ DATABASE ERROR (Models):', mError.message);
            throw mError;
        }
        if (vError) {
            console.error('❌ DATABASE ERROR (Variants):', vError.message);
            throw vError;
        }

        console.log(`✅ DATA ACQUISITION: Fetched ${models?.length || 0} models and ${variants?.length || 0} variants.`);

        // Manual Merge (Bulletproof)
        const groupedData: Record<string, PricelistItem> = {};

        models?.forEach((m: any) => {
            groupedData[m.id] = {
                id: m.id,
                modelName: m.name,
                brand: (m.brand?.toLowerCase() || 'iphone') as 'iphone' | 'samsung' | 'pixel',
                series: m.series,
                capacities: [],
                syncAlert: false
            };
        });

        variants?.forEach((v: any) => {
            if (groupedData[v.model_id]) {
                groupedData[v.model_id].capacities.push({
                    id: v.id,
                    capacity: v.capacity,
                    currentPriceKES: v.price_kes || 0,
                    previousPriceKES: v.previous_price_kes || 0,
                    lastSynced: v.last_updated ? new Date(v.last_updated).toLocaleString() : 'Never',
                    sourcePriceUSD: v.price_usd || 0,
                    isManualOverride: v.is_manual_override || false
                });
            }
        });

        // Filter out models with no prices and convert to array
        const result = Object.values(groupedData).filter(m => m.capacities.length > 0);
        console.log(`🔍 DEBUG: Grouped into ${result.length} unique phone models.`);

        // NOTE: The old "Failover Protocol" (static fallback list with KES 0 prices)
        // was removed 2026-07: it caused phantom devices to appear with fake prices
        // and then vanish when real data arrived. The Pricelist page now shows a
        // loading skeleton instead, and an honest empty state if the DB is empty.

        return result;
    } catch (error) {
        console.error('Error fetching pricelist:', error);
        return [];
    }
};

export const fetchInventoryProducts = async (): Promise<Product[]> => {
    try {
        const { data, error } = await supabase
            .from('products')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;

        return data.map((p: any) => ({
            id: p.id.toString(),
            name: p.name,
            priceKES: parseFloat(p.price_kes),
            discountPriceKES: p.discount_price ? parseFloat(p.discount_price) : undefined,
            imageUrls: p.images && p.images.length > 0 ? p.images : [p.image || 'https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?auto=format&fit=crop&q=80&w=800'],
            variations: Array.isArray(p.shop_variants) ? p.shop_variants : [],
            availability: p.stock_status as Availability,
            shippingDuration: p.shipping_duration || '2-3 Business Days',
            description: p.description || '',
            category: p.category || 'Electronics',
            stockCount: parseInt(p.inventory_quantity || 0),
            videoUrl: p.video_url,
            isFeatured: p.is_featured || false,
            // Strictly === true: before the migration runs the column doesn't
            // exist, and undefined must mean "still additive" so prices stay
            // right regardless of deploy order.
            variantsAbsolute: p.variants_absolute === true
        }));
    } catch (error) {
        console.error('Error fetching inventory:', error);
        return [];
    }
};

export const fetchClientsData = async (): Promise<Client[]> => {
    try {
        const { data, error } = await supabase
            .from('clients')
            .select('*');

        if (error) throw error;

        return data.map((c: any) => ({
            id: c.id,
            name: c.name,
            email: c.email,
            phone: c.phone || '',
            location: c.location || '',
            joinedDate: c.joined_date,
            totalSpentKES: parseFloat(c.total_spent_kes || 0),
            orderCount: parseInt(c.order_count || 0),
            lastOrderDate: c.last_order_date || 'Never',
            interests: c.interests || [],
            purchasedItems: c.purchased_items || [],
            purchaseFrequency: c.purchase_frequency as any || 'Low'
        }));
    } catch (error) {
        console.error('Error fetching clients:', error);
        return [];
    }
};

export const saveClientToSupabase = async (client: Client): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('clients')
            .upsert({
                id: client.id,
                name: client.name,
                email: client.email,
                phone: client.phone,
                location: client.location,
                joined_date: client.joinedDate,
                total_spent_kes: client.totalSpentKES,
                order_count: client.orderCount,
                last_order_date: client.lastOrderDate,
                interests: client.interests,
                purchased_items: client.purchasedItems,
                purchase_frequency: client.purchaseFrequency
            });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error saving client:', error);
        return { success: false, error };
    }
};

export const fetchConsultations = async (): Promise<Consultation[]> => {
    try {
        const { data, error } = await supabase
            .from('consultations')
            .select('*')
            .order('requested_date', { ascending: false });

        if (error) throw error;

        return (data || []).map((c: any) => {
            // Parse requested_date (ISO string) into date and time
            const dateObj = new Date(c.requested_date);
            const dateStr = dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); // e.g. 29 Jan 2026
            const timeStr = dateObj.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }); // e.g. 04:30 PM

            // Normalize status: Map database string to enum string if necessary
            let status = c.status;
            if (status === 'pending_approval') status = ConsultationStatus.PENDING;
            if (status === 'doable') status = ConsultationStatus.DOABLE;
            if (status === 'paid') status = ConsultationStatus.PAID;
            if (status === 'cancelled') status = ConsultationStatus.CANCELLED;

            return {
                id: c.id.toString(),
                name: c.client_name || 'Individual Client',
                email: c.client_email || 'N/A',
                phone: c.client_phone || 'N/A',
                whatsapp: c.client_whatsapp || '',
                date: dateStr,
                time: timeStr,
                topic: c.topic || 'General Sourcing Discussion',
                status: status as ConsultationStatus,
                feeUSD: parseFloat(c.fee_usd || 15)
            };
        });
    } catch (error) {
        console.error('Error fetching consultations:', error);
        return [];
    }
};

export const fetchBlogsData = async (): Promise<BlogPost[]> => {
    try {
        const { data, error } = await supabase
            .from('blogs')
            .select('*')
            .order('date', { ascending: false });

        if (error) throw error;

        return data.map((b: any) => ({
            id: b.id.toString(),
            title: b.title,
            excerpt: b.excerpt,
            content: b.content,
            imageUrl: b.image_url,
            category: b.category,
            date: b.date,
            author: b.author
        }));
    } catch (error) {
        console.error('Error fetching blogs:', error);
        return [];
    }
};

// ========================================
// PHASE 3: ADMIN HUB ENHANCEMENTS

// Invoice Management
export const fetchInvoicesData = async (): Promise<Invoice[]> => {
    try {
        const { data, error } = await supabase
            .from('invoices')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;

        return (data || []).map((inv: any) => ({
            id: inv.id,
            invoiceNumber: inv.invoice_number,
            clientName: inv.client_name,
            clientWhatsapp: inv.client_whatsapp,
            clientEmail: inv.client_email,
            deliveryNote: inv.delivery_note || undefined,
            amountPaidKES: inv.amount_paid_kes || 0,
            productName: inv.product_name,
            quantity: inv.quantity || 1,
            items: inv.items || [],
            status: inv.status as OrderStatus,
            progress: inv.progress || 0,
            lastUpdate: inv.last_update ? new Date(inv.last_update).toLocaleString() : 'Never',
            isPaid: inv.is_paid,
            paymentStatus: (inv.payment_status || (inv.is_paid ? PaymentStatus.PAID : PaymentStatus.UNPAID)) as PaymentStatus,
            totalKES: parseFloat(inv.total_kes || 0),
            buyingPriceKES: parseFloat(inv.buying_price_kes || 0),
            shippingFeeKES: parseFloat(inv.shipping_fee_kes || 0),
            logisticsCostKES: parseFloat(inv.logistics_cost_kes || 0),
            serviceFeeKES: parseFloat(inv.service_fee_kes || 0),
            paystackReference: inv.paystack_reference,
            date: inv.created_at,
            createdAt: inv.created_at,
            currency: inv.currency || 'KES',
            origin: inv.origin || undefined,
            inlandTracking: inv.inland_tracking || undefined,
            containerNumber: inv.container_number || undefined,
            internalStatus: inv.internal_status || undefined,
            estArrival: inv.est_arrival || undefined,
            mombasaArrivedAt: inv.mombasa_arrived_at || undefined,
            reviewRequestedAt: inv.review_requested_at || undefined,
            shippingAgent: inv.shipping_agent || undefined
        }));
    } catch (error) {
        console.error('Error fetching invoices:', error);
        return [];
    }
};

/**
 * Update the logistics/tracking fields on an order. Pass a container number to
 * cascade port-arrival across every order sharing that container (China).
 */
export const updateOrderLogistics = async (
    invoiceId: string,
    fields: {
        origin?: string;
        inlandTracking?: string;
        containerNumber?: string;
        internalStatus?: string;
        estArrival?: string | null;
        mombasaArrivedAt?: string | null;
        status?: string;   // client-facing OrderStatus (kept in sync)
        progress?: number; // client-facing progress bar
    }
): Promise<{ success: boolean; error?: any }> => {
    try {
        const payload: any = {};
        if (fields.origin !== undefined) payload.origin = fields.origin;
        if (fields.inlandTracking !== undefined) payload.inland_tracking = fields.inlandTracking;
        if (fields.containerNumber !== undefined) payload.container_number = fields.containerNumber;
        if (fields.internalStatus !== undefined) payload.internal_status = fields.internalStatus;
        if (fields.estArrival !== undefined) payload.est_arrival = fields.estArrival;
        if (fields.mombasaArrivedAt !== undefined) payload.mombasa_arrived_at = fields.mombasaArrivedAt;
        if (fields.status !== undefined) payload.status = fields.status;
        if (fields.progress !== undefined) payload.progress = fields.progress;
        payload.last_update = new Date().toISOString();

        const { error } = await supabase.from('invoices').update(payload).eq('id', invoiceId);
        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating order logistics:', error);
        return { success: false, error };
    }
};

export const getUserInvoices = async (userId: string): Promise<Invoice[]> => {
    try {
        const { data, error } = await supabase
            .from('invoices')
            .select('*')
            .eq('user_id', userId)
            .order('created_at', { ascending: false });

        if (error) throw error;

        return (data || []).map((inv: any) => ({
            id: inv.id,
            invoiceNumber: inv.invoice_number,
            clientName: inv.client_name,
            clientWhatsapp: inv.client_whatsapp,
            clientEmail: inv.client_email,
            deliveryNote: inv.delivery_note || undefined,
            amountPaidKES: inv.amount_paid_kes || 0,
            productName: inv.product_name,
            quantity: inv.quantity || 1,
            items: inv.items || [],
            status: inv.status as OrderStatus,
            progress: inv.progress || 0,
            lastUpdate: inv.last_update ? new Date(inv.last_update).toLocaleString() : 'Never',
            isPaid: inv.is_paid,
            paymentStatus: (inv.payment_status || (inv.is_paid ? PaymentStatus.PAID : PaymentStatus.UNPAID)) as PaymentStatus,
            totalKES: parseFloat(inv.total_kes || 0),
            buyingPriceKES: parseFloat(inv.buying_price_kes || 0),
            shippingFeeKES: parseFloat(inv.shipping_fee_kes || 0),
            logisticsCostKES: parseFloat(inv.logistics_cost_kes || 0),
            serviceFeeKES: parseFloat(inv.service_fee_kes || 0),
            paystackReference: inv.paystack_reference,
            date: inv.created_at,
            createdAt: inv.created_at,
            currency: inv.currency || 'KES'
        }));
    } catch (error) {
        console.error('Error fetching user invoices:', error);
        return [];
    }
};

// Public order tracking. Reads through the `track_order` DB function, which is
// the ONLY doorway guests have into invoices — it returns status-level fields
// only (no client name, phone, email, or prices), so no customer data leaks.
// A leading # and the IG-/LG-/INV- display prefixes are tolerated server-side.
export const fetchInvoiceByNumber = async (invoiceNumber: string): Promise<Invoice | null> => {
    const code = (invoiceNumber || '').trim();
    if (!code) return null;

    const toInvoice = (row: any): Invoice => ({
        id: row.invoice_number,               // no internal id is exposed publicly
        invoiceNumber: row.invoice_number,
        clientName: '',                       // withheld for privacy
        productName: row.product_name,
        quantity: 1,
        items: [],
        status: row.status as OrderStatus,
        progress: row.progress || 0,
        lastUpdate: row.last_update ? new Date(row.last_update).toLocaleString() : 'Never',
        isPaid: false,
        paymentStatus: PaymentStatus.UNPAID,
        totalKES: 0,
        date: row.created_at,
        createdAt: row.created_at,
        currency: (row.currency || 'KES') as Invoice['currency'],
    });

    try {
        const { data, error } = await supabase.rpc('track_order', { code });
        if (!error) {
            const row = Array.isArray(data) ? data[0] : data;
            return row ? toInvoice(row) : null;
        }
        // If the function isn't deployed yet (rollout window), fall back below.
        console.warn('track_order unavailable, falling back to direct read:', error.message);
    } catch (e) {
        console.warn('track_order call failed, falling back:', e);
    }

    // Fallback: legacy direct read (works only while the table is still readable).
    try {
        const raw = code.replace(/[%_]/g, '').replace(/[.,\s]+$/, '');
        const noHash = raw.replace(/^#/, '');
        const stripped = noHash.replace(/^(IG|LG|INV)-/i, '');
        const candidates = new Set<string>([raw, noHash, stripped].filter(Boolean));
        const ors = [...candidates]
            .flatMap(c => [
                `invoice_number.ilike.${c}`,
                `invoice_number.ilike.%${c}`,
                `paystack_reference.ilike.${c}`,
            ])
            .join(',');
        const { data: rows } = await supabase.from('invoices').select('invoice_number, product_name, status, progress, last_update, created_at, currency').or(ors).limit(1);
        const row = rows?.[0];
        return row ? toInvoice(row) : null;
    } catch (error) {
        console.error('Error tracking order:', error);
        return null;
    }
};

// Mark that the review request was sent for a delivered order, so it drops out
// of the "To review" list. Admin-only (RLS). Optimistic — failures are non-fatal.
export const markReviewRequested = async (id: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('invoices')
            .update({ review_requested_at: new Date().toISOString() })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error marking review requested:', error);
        return { success: false, error };
    }
};

export const updateInvoiceStatus = async (id: string, status: OrderStatus, progress: number): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('invoices')
            .update({
                status,
                progress,
                last_update: new Date().toISOString()
            })
            .eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating invoice status:', error);
        return { success: false, error };
    }
};

/**
 * Set an invoice's payment status AND keep `amount_paid_kes` honest with it.
 *
 * The status on its own cannot answer "how much do they still owe" — that is
 * arithmetic on the amount actually paid. Leaving the figure untouched is what
 * made a partially-paid order report its whole total as the outstanding
 * balance, in the Manager's answers, the WhatsApp drafts and the client's
 * emailed invoice alike.
 *
 * Paid   → the full total is on record.
 * Unpaid → nothing is on record.
 * Partly → the caller must say how much; without it we cannot compute a balance.
 */
export const updateInvoicePaymentStatus = async (
    id: string,
    paymentStatus: PaymentStatus,
    amountPaidKES?: number
): Promise<{ success: boolean; error?: any }> => {
    try {
        const payload: any = {
            payment_status: paymentStatus,
            is_paid: paymentStatus === PaymentStatus.PAID,
            last_update: new Date().toISOString()
        };

        if (paymentStatus === PaymentStatus.PAID) {
            // Settle it against the invoice total unless an explicit figure came in.
            if (typeof amountPaidKES === 'number') {
                payload.amount_paid_kes = amountPaidKES;
            } else {
                const { data } = await supabase.from('invoices').select('total_kes').eq('id', id).maybeSingle();
                if (data?.total_kes != null) payload.amount_paid_kes = data.total_kes;
            }
        } else if (paymentStatus === PaymentStatus.UNPAID) {
            payload.amount_paid_kes = 0;
        } else if (typeof amountPaidKES === 'number') {
            payload.amount_paid_kes = amountPaidKES;
        }

        const { error } = await supabase.from('invoices').update(payload).eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating invoice payment status:', error);
        return { success: false, error };
    }
};

export const updateInvoiceBreakdown = async (
    id: string,
    breakdown: { buyingPriceKES: number, shippingFeeKES: number, logisticsCostKES: number, serviceFeeKES: number, createdAt?: string, paystackReference?: string }
): Promise<{ success: boolean; error?: any }> => {
    try {
        const updatePayload: any = {
            buying_price_kes: breakdown.buyingPriceKES,
            shipping_fee_kes: breakdown.shippingFeeKES,
            logistics_cost_kes: breakdown.logisticsCostKES,
            service_fee_kes: breakdown.serviceFeeKES,
            last_update: new Date().toISOString()
        };
        if (breakdown.createdAt) {
          updatePayload.created_at = breakdown.createdAt;
        }
        if (breakdown.paystackReference !== undefined) {
          updatePayload.paystack_reference = breakdown.paystackReference;
        }

        const { error } = await supabase
            .from('invoices')
            .update(updatePayload)
            .eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating invoice breakdown:', error);
        return { success: false, error };
    }
};

/**
 * Amend an existing invoice — the client, what it's for, the lines on it, the
 * total, and the internal cost breakdown.
 *
 * Only the keys actually passed are written, so this can never blank a field
 * the caller didn't touch. The order number is deliberately NOT amendable: it
 * is the reference on receipts and payment links already in customers' hands.
 */
export const updateInvoiceDetails = async (
    id: string,
    patch: Partial<Invoice>
): Promise<{ success: boolean; error?: any }> => {
    try {
        const row: any = { last_update: new Date().toISOString() };
        const set = (key: keyof Invoice, column: string, transform?: (v: any) => any) => {
            if (patch[key] !== undefined) row[column] = transform ? transform(patch[key]) : patch[key];
        };

        set('clientName', 'client_name');
        set('clientWhatsapp', 'client_whatsapp', v => v || null);
        set('clientEmail', 'client_email', v => v || null);
        set('deliveryNote', 'delivery_note', v => v || null);
        set('productName', 'product_name');
        set('quantity', 'quantity');
        set('items', 'items', v => v || []);
        set('totalKES', 'total_kes');
        set('amountPaidKES', 'amount_paid_kes');
        set('buyingPriceKES', 'buying_price_kes');
        set('shippingFeeKES', 'shipping_fee_kes');
        set('logisticsCostKES', 'logistics_cost_kes');
        set('serviceFeeKES', 'service_fee_kes');
        set('currency', 'currency');
        set('createdAt', 'created_at');
        set('paystackReference', 'paystack_reference', v => v || null);
        set('paymentStatus', 'payment_status');
        set('isPaid', 'is_paid');

        const { error } = await supabase.from('invoices').update(row).eq('id', id);
        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error amending invoice:', error);
        return { success: false, error };
    }
};

export const createManualInvoice = async (invoiceData: Partial<Invoice>): Promise<{ success: boolean; error?: any; id?: string; invoiceNumber?: string }> => {
    try {
        // Order number is assigned by the database (LG100001, LG100002, …) via an
        // atomic sequence, so two orders can never collide. We only pass one if the
        // caller explicitly supplied it; otherwise we omit it and read back what the
        // DB assigned. (Admins can read the row back under their RLS policy.)

        const { data, error } = await supabase
            .from('invoices')
            .insert({
                ...(invoiceData.invoiceNumber ? { invoice_number: invoiceData.invoiceNumber } : {}),
                client_name: invoiceData.clientName,
                client_whatsapp: invoiceData.clientWhatsapp,
                client_email: (invoiceData as any).clientEmail || null,
                delivery_note: (invoiceData as any).deliveryNote || null,
                product_name: invoiceData.productName,
                quantity: invoiceData.quantity || 1,
                items: invoiceData.items || [],
                total_kes: invoiceData.totalKES,
                buying_price_kes: invoiceData.buyingPriceKES || 0,
                shipping_fee_kes: invoiceData.shippingFeeKES || 0,
                logistics_cost_kes: invoiceData.logisticsCostKES || 0,
                service_fee_kes: invoiceData.serviceFeeKES || 0,
                status: OrderStatus.RECEIVED_BY_AGENT,
                is_paid: invoiceData.isPaid || false,
                payment_status: invoiceData.paymentStatus || (invoiceData.isPaid ? PaymentStatus.PAID : PaymentStatus.UNPAID),
                // Record what was paid at the moment the order is created. This
                // was previously left unset, so a manual order marked Paid
                // stored nothing and read back as owing its whole total.
                amount_paid_kes: invoiceData.amountPaidKES != null
                    ? invoiceData.amountPaidKES
                    : (invoiceData.isPaid ? (invoiceData.totalKES || 0) : 0),
                paystack_reference: invoiceData.paystackReference || null,
                progress: 10,
                last_update: new Date().toISOString(),
                user_id: invoiceData.userId, // Optional link to user account
                created_at: invoiceData.createdAt || new Date().toISOString(),
                currency: invoiceData.currency || 'KES'
            })
            .select('id, invoice_number')
            .maybeSingle();

        if (error) throw error;
        return { success: true, id: data?.id, invoiceNumber: data?.invoice_number };
    } catch (error) {
        console.error('Error creating manual invoice:', error);
        return { success: false, error };
    }
};

export const deleteInvoice = async (invoiceId: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('invoices')
            .delete()
            .eq('id', invoiceId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error deleting invoice:', error);
        return { success: false, error };
    }
};
// ========================================

// Price Calculator with Full Fee Structure
export const calculateFinalPrice = async (baseUSD: number): Promise<{
    buyingPriceKES: number;
    logisticsFeeKES: number;
    serviceFeeKES: number;
    totalKES: number;
    breakdown: string;
}> => {
    try {
        // Fetch exchange rate from app_settings
        const { data, error } = await supabase
            .from('app_settings')
            .select('value')
            .eq('key', 'KES_PER_USD')
            .single();

        const KES_PER_USD = error ? 135 : parseFloat(data.value);

        // 1. Buying Price
        const buyingPriceKES = baseUSD * KES_PER_USD;

        // 2. Logistics Fee: $20 flat + 3.5% of item value
        const logisticsFeeUSD = 20 + (baseUSD * 0.035);
        const logisticsFeeKES = logisticsFeeUSD * KES_PER_USD;

        // 3. Service Fee (Conditional)
        let serviceFeeUSD;
        if (baseUSD <= 750) {
            serviceFeeUSD = 30; // Flat $30
        } else {
            serviceFeeUSD = baseUSD * 0.045; // 4.5% of value
        }
        const serviceFeeKES = serviceFeeUSD * KES_PER_USD;

        // 4. Total (Round UP)
        const totalKES = Math.ceil(buyingPriceKES + logisticsFeeKES + serviceFeeKES);

        return {
            buyingPriceKES: Math.round(buyingPriceKES),
            logisticsFeeKES: Math.round(logisticsFeeKES),
            serviceFeeKES: Math.round(serviceFeeKES),
            totalKES,
            breakdown: `Base: ${buyingPriceKES.toFixed(0)} + Logistics: ${logisticsFeeKES.toFixed(0)} + Service: ${serviceFeeKES.toFixed(0)} = ${totalKES} KES`
        };
    } catch (error) {
        console.error('Error calculating price:', error);
        throw error;
    }
};

// Product CRUD Operations
export const createProduct = async (productData: Partial<Product>): Promise<{ success: boolean; error?: any; id?: string }> => {
    try {
        const { data, error } = await supabase
            .from('products')
            .insert({
                name: productData.name,
                price_kes: productData.priceKES,
                discount_price: productData.discountPriceKES,
                images: productData.imageUrls || [],
                description: productData.description,
                category: productData.category || 'Electronics',
                stock_status: productData.availability || 'In Stock',
                inventory_quantity: productData.stockCount || 0,
                shop_variants: productData.variations || [],
                video_url: productData.videoUrl,
                shipping_duration: (productData as any).shippingDuration
            })
            .select()
            .single();

        if (error) throw error;
        return { success: true, id: data.id };
    } catch (error) {
        console.error('Error creating product:', error.message || error);
        return { success: false, error };
    }
};

export const updateProduct = async (productId: string, updates: Partial<Product>): Promise<{ success: boolean; error?: any }> => {
    try {
        const updateData: any = {};
        if (updates.name) updateData.name = updates.name;
        if (updates.priceKES) updateData.price_kes = updates.priceKES;
        if (updates.discountPriceKES !== undefined) updateData.discount_price = updates.discountPriceKES;
        if (updates.imageUrls) updateData.images = updates.imageUrls;
        if (updates.description) updateData.description = updates.description;
        if (updates.category) updateData.category = updates.category;
        if (updates.availability) updateData.stock_status = updates.availability;
        if (updates.stockCount !== undefined) updateData.inventory_quantity = updates.stockCount;
        if ((updates as any).isFeatured !== undefined) updateData.is_featured = (updates as any).isFeatured;
        if (updates.variations) updateData.shop_variants = updates.variations;
        if (updates.videoUrl !== undefined) updateData.video_url = updates.videoUrl;
        if ((updates as any).shippingDuration) updateData.shipping_duration = (updates as any).shippingDuration;

        const { error } = await supabase
            .from('products')
            .update(updateData)
            .eq('id', productId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating product:', error.message || error);
        return { success: false, error };
    }
};

// ── Shipping agent tags ─────────────────────────────────────────────────────

export interface ShippingAgent { id: string; name: string; color: string; }

/** Admin: the list of shipping agents you tag orders with. */
export const fetchShippingAgents = async (): Promise<ShippingAgent[]> => {
    try {
        const { data, error } = await supabase
            .from('shipping_agents')
            .select('id, name, color')
            .order('name');
        if (error || !data) return [];
        return data.map((a: any) => ({ id: a.id, name: a.name, color: a.color || 'slate' }));
    } catch {
        return [];
    }
};

export const createShippingAgent = async (name: string, color: string): Promise<{ success: boolean; error?: string; agent?: ShippingAgent }> => {
    try {
        const { data, error } = await supabase
            .from('shipping_agents')
            .insert({ name: name.trim(), color })
            .select('id, name, color')
            .single();
        if (error) throw error;
        return { success: true, agent: { id: data.id, name: data.name, color: data.color } };
    } catch (e: any) {
        const msg = /duplicate|unique/i.test(e.message || '') ? 'You already have an agent with that name.' : (e.message || 'Could not save the agent.');
        return { success: false, error: msg };
    }
};

export const deleteShippingAgent = async (id: string): Promise<{ success: boolean }> => {
    const { error } = await supabase.from('shipping_agents').delete().eq('id', id);
    return { success: !error };
};

/** Tag (or untag, with null) an order with the agent that shipped it. */
export const setInvoiceShippingAgent = async (invoiceId: string, agentName: string | null): Promise<{ success: boolean; error?: string }> => {
    try {
        const { error } = await supabase
            .from('invoices')
            .update({ shipping_agent: agentName })
            .eq('id', invoiceId);
        if (error) throw error;
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};

// ── Back-in-stock waitlist ──────────────────────────────────────────────────

// A shopper on an out-of-stock item leaves their email. Anon can INSERT only
// (they can't read the list); a duplicate pending signup is treated as success.
export const requestStockAlert = async (productId: string, email: string): Promise<{ success: boolean; error?: string }> => {
    try {
        const clean = (email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return { success: false, error: 'Please enter a valid email address.' };
        const { error } = await supabase.from('stock_notifications').insert({ product_id: productId, email: clean });
        // 23505 = unique violation → they're already on the waitlist. Treat as success.
        if (error && (error.code === '23505' || /duplicate/i.test(error.message || ''))) return { success: true };
        if (error) throw error;
        return { success: true };
    } catch (e: any) {
        console.error('requestStockAlert error:', e);
        return { success: false, error: e.message || 'Could not save your request. Please try again.' };
    }
};

// How many shoppers are on each product's back-in-stock waitlist (pending only).
// Returns { [productId]: count }. Admin-only via RLS.
export const fetchWaitlistCounts = async (): Promise<Record<string, number>> => {
    try {
        const { data, error } = await supabase
            .from('stock_notifications')
            .select('product_id')
            .is('notified_at', null);
        if (error || !data) return {};
        const counts: Record<string, number> = {};
        for (const r of data) counts[r.product_id] = (counts[r.product_id] || 0) + 1;
        return counts;
    } catch {
        return {};
    }
};

/**
 * What this product's stock says RIGHT NOW.
 *
 * The shop loads its catalogue once. A tab left open all afternoon, or two
 * people on the last piece at the same time, will happily sell stock that has
 * already gone. Re-read the row before taking payment.
 *
 * Returns null if it can't be checked — the caller lets the sale through
 * rather than blocking a real customer over a network blip.
 */
export const fetchLiveStock = async (
    productId: string
): Promise<{ stockCount: number; variations: any[] } | null> => {
    try {
        const { data, error } = await supabase
            .from('products')
            .select('inventory_quantity, shop_variants')
            .eq('id', productId)
            .single();
        if (error || !data) return null;
        return {
            stockCount: data.inventory_quantity || 0,
            variations: Array.isArray(data.shop_variants) ? data.shop_variants : [],
        };
    } catch {
        return null;
    }
};

// Everyone who ever asked to be told about a restock, notified or not — these
// are addresses that put their hand up for a product, so they belong in the
// audience list even after the alert went out.
export const fetchWaitlistEmails = async (): Promise<{ email: string; createdAt: string }[]> => {
    try {
        const { data, error } = await supabase
            .from('stock_notifications')
            .select('email, created_at')
            .order('created_at', { ascending: false });
        if (error || !data) return [];
        return data
            .filter((r: any) => r.email)
            .map((r: any) => ({ email: r.email, createdAt: r.created_at }));
    } catch {
        return [];
    }
};

// When a product is restocked, email everyone waiting on it, then mark them done
// so they're never emailed twice. Admin-only (relies on admin RLS to read the list).
export const notifyBackInStock = async (product: Product): Promise<{ notified: number }> => {
    try {
        const { data: rows, error } = await supabase
            .from('stock_notifications')
            .select('id, email')
            .eq('product_id', product.id)
            .is('notified_at', null);
        if (error || !rows || rows.length === 0) return { notified: 0 };

        const recipients = [...new Set(rows.map(r => (r.email || '').trim().toLowerCase()).filter(Boolean))];
        const origin = typeof window !== 'undefined' ? window.location.origin : 'https://legitgrinder.com';
        const auth = await adminAuthHeader();
        if (!auth) return { notified: 0 };
        const res = await fetch('/api/notify-restock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...auth },
            body: JSON.stringify({
                productName: product.name,
                productUrl: `${origin}/shop?product=${product.id}`,
                imageUrl: product.imageUrls?.[0],
                priceKES: product.discountPriceKES || product.priceKES,
                currency: 'KES',
                // Clickable options (sizes/variants) — each becomes a button that
                // deep-links to the shop with that option pre-selected, ready to buy.
                variations: (product.variations || [])
                    .filter(v => v && v.name)
                    .map(v => ({ name: v.name, type: v.type })),
                recipients,
            }),
        });
        const data = await res.json().catch(() => ({} as any));
        if (!res.ok || !data.success) {
            logSentEmail({
                kind: 'restock', recipient: recipients, subject: `${product.name} is back in stock`,
                status: 'failed', error: data?.error || `HTTP ${res.status}`, reference: product.name,
            });
            return { notified: 0 };
        }

        logSentEmail({
            kind: 'restock', recipient: recipients, subject: `${product.name} is back in stock`,
            status: 'sent', reference: product.name,
        });
        await supabase.from('stock_notifications')
            .update({ notified_at: new Date().toISOString() })
            .in('id', rows.map(r => r.id));
        return { notified: recipients.length };
    } catch (e) {
        console.error('notifyBackInStock error:', e);
        return { notified: 0 };
    }
};

export const deleteProduct = async (productId: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('products')
            .delete()
            .eq('id', productId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error deleting product:', error);
        return { success: false, error };
    }
};

// Client Management
export const updateClient = async (clientId: string, updates: Partial<Client>): Promise<{ success: boolean; error?: any }> => {
    try {
        const updateData: any = {};
        if (updates.name) updateData.name = updates.name;
        if (updates.email) updateData.email = updates.email;
        if (updates.phone) updateData.phone = updates.phone;
        if (updates.location) updateData.location = updates.location;
        if (updates.interests) updateData.interests = updates.interests;
        if (updates.totalSpentKES !== undefined) updateData.total_spent_kes = updates.totalSpentKES;
        if (updates.orderCount !== undefined) updateData.order_count = updates.orderCount;
        if (updates.lastOrderDate) updateData.last_order_date = updates.lastOrderDate;
        if (updates.purchasedItems) updateData.purchased_items = updates.purchasedItems;
        if (updates.purchaseFrequency) updateData.purchase_frequency = updates.purchaseFrequency;

        const { error } = await supabase
            .from('clients')
            .update(updateData)
            .eq('id', clientId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating client:', error);
        return { success: false, error };
    }
};

export const deleteClient = async (clientId: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('clients')
            .delete()
            .eq('id', clientId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error deleting client:', error);
        return { success: false, error };
    }
};

// Consultation Management
export const updateConsultation = async (
    consultationId: string,
    status: ConsultationStatus
): Promise<{ success: boolean; error?: any }> => {
    try {
        // Map UI status back to database format
        let dbStatus = status as string;
        if (status === ConsultationStatus.PENDING) dbStatus = 'pending_approval';
        if (status === ConsultationStatus.DOABLE) dbStatus = 'doable';
        if (status === ConsultationStatus.PAID) dbStatus = 'paid';
        if (status === ConsultationStatus.CANCELLED) dbStatus = 'cancelled';

        const { error } = await supabase
            .from('consultations')
            .update({ status: dbStatus })
            .eq('id', consultationId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating consultation:', error);
        return { success: false, error };
    }
};

// Stock Status Helper (for Shop display)
export const getStockStatus = (quantity: number): string => {
    if (quantity === 0) return 'Out of Stock';
    if (quantity <= 5) return 'Low Stock';
    if (quantity <= 15) return 'In Stock';
    return 'High Stock';
};

// Update Pricelist Item with Calculator
export const updatePricelistItem = async (
    variantId: string,
    priceUSD: number,
    manualOverride: boolean = false,
    manualKES?: number
): Promise<{ success: boolean; calculatedKES?: number; error?: any }> => {
    try {
        // 1. Get current price to archive it as previous_price_kes
        const { data: currentVariant } = await supabase
            .from('pricelist_variants')
            .select('price_kes')
            .eq('id', variantId)
            .single();

        let priceKES = manualKES;

        if (!manualOverride) {
            // Auto-calculate using the price calculator
            const calculation = await calculateFinalPrice(priceUSD);
            priceKES = calculation.totalKES;
        }

        const updateData: any = {
            price_usd: priceUSD,
            last_updated: new Date().toISOString(),
            is_manual_override: manualOverride,
            previous_price_kes: currentVariant?.price_kes || 0
        };

        if (priceKES) {
            updateData.price_kes = priceKES;
        }

        const { error } = await supabase
            .from('pricelist_variants')
            .update(updateData)
            .eq('id', variantId);

        if (error) throw error;
        return { success: true, calculatedKES: priceKES };
    } catch (error) {
        console.error('Error updating pricelist item:', error);
        return { success: false, error };
    }
};

// Blog Management
export const createBlog = async (blogData: Partial<BlogPost>): Promise<{ success: boolean; error?: any; id?: string }> => {
    try {
        const { data, error } = await supabase
            .from('blogs')
            .insert({
                title: blogData.title,
                excerpt: blogData.excerpt,
                content: blogData.content,
                image_url: blogData.imageUrl,
                category: blogData.category,
                author: blogData.author,
                date: blogData.date || new Date().toISOString()
            })
            .select()
            .single();

        if (error) throw error;
        return { success: true, id: data.id };
    } catch (error) {
        console.error('Error creating blog:', error);
        return { success: false, error };
    }
};

export const updateBlog = async (blogId: string, updates: Partial<BlogPost>): Promise<{ success: boolean; error?: any }> => {
    try {
        const updateData: any = {};
        if (updates.title) updateData.title = updates.title;
        if (updates.excerpt) updateData.excerpt = updates.excerpt;
        if (updates.content) updateData.content = updates.content;
        if (updates.imageUrl) updateData.image_url = updates.imageUrl;
        if (updates.category) updateData.category = updates.category;
        if (updates.author) updateData.author = updates.author;
        if (updates.date) updateData.date = updates.date;

        const { error } = await supabase
            .from('blogs')
            .update(updateData)
            .eq('id', blogId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating blog:', error);
        return { success: false, error };
    }
};

export const deleteBlog = async (blogId: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('blogs')
            .delete()
            .eq('id', blogId);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error deleting blog:', error);
        return { success: false, error };
    }
};

// Consultation Request (Public)
export const submitConsultation = async (consultationData: any): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('consultations')
            .insert({
                client_name: consultationData.client_name,
                client_email: consultationData.client_email || 'not-provided@legitgrinder.com',
                client_phone: consultationData.client_phone || consultationData.client_whatsapp,
                client_whatsapp: consultationData.client_whatsapp,
                requested_date: consultationData.requested_date || new Date().toISOString(),
                topic: consultationData.topic,
                status: 'pending_approval',
                payment_status: 'unpaid',
                fee_usd: 15
            });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error submitting consultation:', error);
        return { success: false, error };
    }
};

// Sourcing Management (Phase 4)
export const submitSourcingRequest = async (request: Partial<SourcingRequest>): Promise<{ success: boolean; error?: any; id?: number }> => {
    try {
        const { error } = await supabase
            .from('sourcing_requests')
            .insert({
                client_name: request.clientName,
                client_whatsapp: request.clientWhatsapp,
                product_name: request.productName,
                product_category: request.productCategory,
                product_link: request.productLink,
                estimated_quantity: request.estimatedQuantity || 1,
                shipping_preference: request.shippingPreference,
                item_type: request.itemType,
                target_budget_kes: request.targetBudgetKES,
                urgency: request.urgency || 'Medium',
                status: 'pending',
                // Shipping calculator fields
                shipping_weight: request.shippingWeight,
                package_length: request.packageLength,
                package_width: request.packageWidth,
                package_height: request.packageHeight,
                calculated_cbm: request.calculatedCBM,
                estimated_shipping_cost: request.estimatedShippingCost
            });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error submitting sourcing request:', error);
        return { success: false, error };
    }
};

export const fetchSourcingRequests = async (): Promise<SourcingRequest[]> => {
    try {
        const { data, error } = await supabase
            .from('sourcing_requests')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;

        return (data || []).map((r: any) => ({
            id: r.id,
            clientName: r.client_name,
            clientWhatsapp: r.client_whatsapp,
            productName: r.product_name,
            productCategory: r.product_category,
            productLink: r.product_link,
            estimatedQuantity: r.estimated_quantity,
            shippingPreference: r.shipping_preference,
            itemType: r.item_type,
            targetBudgetKES: r.target_budget_kes ? parseFloat(r.target_budget_kes) : undefined,
            urgency: r.urgency,
            status: r.status,
            createdAt: r.created_at
        }));
    } catch (error) {
        console.error('Error fetching sourcing requests:', error);
        return [];
    }
};

export const updateSourcingStatus = async (id: number, status: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('sourcing_requests')
            .update({ status })
            .eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating sourcing status:', error);
        return { success: false, error };
    }
};

/**
 * A sale made off the shelf, where the money never went through the site —
 * the WhatsApp path, and walk-ins.
 *
 * Stock was always deducted for these; the money never was, so KES 29,050 of
 * real shop sales sat outside every revenue figure while the pieces left the
 * shelf. This writes the same kind of PAID invoice that checkout writes, so
 * Reports, the revenue tiles, the six-month chart and the receipts all see it.
 *
 * `costKES` is what the piece cost him. Given one, the margin is stored as
 * the earned fee, because on a shop sale the margin IS the earnings — unlike
 * an import, where the fee is a line of its own. Left out, the order simply
 * reports no earnings, which is honest: nobody knows what it made.
 *
 * No `items`, deliberately: checkout does not set them either, and a line
 * total that rounds away from the invoice total is exactly how the three
 * mismatched invoices happened.
 */
export const recordShopSale = async (sale: {
    clientName?: string;
    productName: string;
    quantity?: number;
    receivedKES: number;
    costKES?: number;
}): Promise<{ success: boolean; invoiceNumber?: string; error?: string }> => {
    try {
        const received = Math.max(0, Math.round(Number(sale.receivedKES) || 0));
        if (received <= 0) return { success: false, error: 'Type the amount you received.' };

        const row: any = {
            client_name: (sale.clientName || '').trim() || 'Walk-in customer',
            product_name: sale.productName,
            quantity: sale.quantity || 1,
            total_kes: received,
            amount_paid_kes: received,
            is_paid: true,
            payment_status: PaymentStatus.PAID,
            status: OrderStatus.DELIVERED,
            progress: 100,
            delivery_note: SHOP_SALE_NOTE,
        };
        if (sale.costKES != null && Number.isFinite(Number(sale.costKES))) {
            const cost = Math.max(0, Math.round(Number(sale.costKES)));
            row.buying_price_kes = cost;
            row.service_fee_kes = Math.max(0, received - cost);
        }

        const { data, error } = await supabase
            .from('invoices')
            .insert(row)
            .select('invoice_number')
            .maybeSingle();
        if (error) throw error;
        return { success: true, invoiceNumber: data?.invoice_number };
    } catch (error: any) {
        return { success: false, error: error.message || String(error) };
    }
};

// Payment & Invoice Management (Phase 5)
/**
 * Take every chosen option off the shelf in one go — board AND container.
 *
 * decrement_variant_stock only handles one option and drops the product count
 * each time it runs, so calling it per option took two boards off for one sale.
 * Falls back to it when the newer function is not installed yet, so the shop
 * behaves whichever order the deploy and the migration happen in.
 */
export const decrementVariantOptions = async (
    productId: string,
    options: { type?: string; name: string }[],
    qty: number,
): Promise<any[] | null> => {
    const picked = options.filter(o => o && o.name).map(o => ({ type: o.type || 'Other', name: o.name }));
    const { data, error } = await supabase.rpc('decrement_variant_options', {
        p_product_id: productId,
        p_options: picked,
        p_qty: qty,
    });
    if (!error) return Array.isArray(data) ? data : null;

    console.warn('decrement_variant_options unavailable, deducting the first option only:', error.message);
    if (!picked.length) return null;
    const { data: legacy } = await supabase.rpc('decrement_variant_stock', {
        p_product_id: productId,
        p_variant_type: picked[0].type,
        p_variant_name: picked[0].name,
        p_qty: qty,
    });
    return Array.isArray(legacy) ? legacy : null;
};

export const createInvoice = async (invoice: Partial<Invoice>): Promise<{ success: boolean; error?: any; id?: string; invoiceNumber?: string }> => {
    try {
        console.log("💾 Recording Invoice for reference:", invoice.paystackReference);

        // Let the DB assign the sequential order number (LG100001…) unless one
        // was supplied.
        //
        // Do NOT ask for the new row back. A guest is allowed to CREATE an order
        // but has no permission to read one, and Postgres applies that to the
        // RETURNING clause too — so asking for the row made it refuse the whole
        // statement and the order was never written at all. Every purchase by
        // someone who was not signed in was lost that way: money taken, stock
        // deducted, no record and no receipt.
        const { error } = await supabase
            .from('invoices')
            .insert({
                user_id: invoice.userId,
                client_name: invoice.clientName,
                product_name: invoice.productName,
                quantity: invoice.quantity || 1,
                total_kes: invoice.totalKES,
                is_paid: invoice.isPaid || false,
                payment_status: invoice.paymentStatus || (invoice.isPaid ? PaymentStatus.PAID : PaymentStatus.UNPAID),
                status: invoice.status || OrderStatus.RECEIVED_BY_AGENT,
                ...(invoice.invoiceNumber ? { invoice_number: invoice.invoiceNumber } : {}),
                paystack_reference: invoice.paystackReference,
                progress: invoice.progress || 0
            });

        if (error) {
            console.error('CRITICAL: Invoice Persistence Failed:', error.message);
            throw error;
        }

        // Read the number back through the public tracking function, which is
        // built for exactly this and matches on the payment reference.
        let invoiceNumber = invoice.invoiceNumber;
        if (!invoiceNumber && invoice.paystackReference) {
            const { data: tracked } = await supabase.rpc('track_order', { code: invoice.paystackReference });
            if (Array.isArray(tracked) && tracked[0]?.invoice_number) invoiceNumber = tracked[0].invoice_number;
        }

        return { success: true, invoiceNumber };
    } catch (error: any) {
        return { success: false, error: error.message || error };
    }
};

export const verifyPaystackPayment = async (reference: string): Promise<{ success: boolean; data?: any; error?: any }> => {
    try {
        const { data, error } = await supabase.functions.invoke('verify-paystack', {
            body: { reference }
        });

        if (error) {
            // Enhanced error detection for unreachable functions
            if (error.message?.includes('Edge Function') || error.message?.includes('failed to fetch')) {
                return { success: false, error: { message: 'VERIFICATION_OFFLINE', details: error.message } };
            }
            throw error;
        }
        return { success: true, data };
    } catch (error: any) {
        console.error('Error verifying Paystack payment:', error);
        return { success: false, error: { message: error.message || 'Unknown verification error' } };
    }
};

// Analytics & Visits
export const logVisit = async (): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('site_visits')
            .insert({
                path: window.location.pathname,
                user_agent: navigator.userAgent
            });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error logging visit:', error);
        return { success: false, error };
    }
};

export const fetchVisitCount = async (): Promise<number> => {
    try {
        const { count, error } = await supabase
            .from('site_visits')
            .select('*', { count: 'exact', head: true });

        if (error) throw error;
        return count || 0;
    } catch (error) {
        console.error('Error fetching visit count:', error);
        return 0;
    }
};

// eBooks & Digital Assets
export const fetchEBooks = async (): Promise<EBook[]> => {
    try {
        const { data, error } = await supabase
            .from('ebooks')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;
        return (data || []).map(b => ({
            id: b.id,
            title: b.title,
            author: b.author,
            description: b.description,
            priceKES: b.price_kes,
            discountPriceKES: b.discount_price_kes,
            coverImage: b.cover_image,
            content: b.content,
            pdfUrl: b.pdf_url,
            createdAt: b.created_at
        }));
    } catch (error) {
        console.error('Error fetching ebooks:', error);
        return [];
    }
};

export const fetchUserPurchasedBooks = async (userId: string): Promise<string[]> => {
    try {
        const { data, error } = await supabase
            .from('ebook_purchases')
            .select('book_id')
            .eq('user_id', userId);

        if (error) throw error;
        return (data || []).map(p => p.book_id);
    } catch (error) {
        console.error('Error fetching user purchases:', error);
        return [];
    }
};

export const recordBookPurchase = async (userId: string, bookId: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('ebook_purchases')
            .insert({ user_id: userId, book_id: bookId });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error recording book purchase:', error);
        return { success: false, error };
    }
};

export const createEBook = async (book: Partial<EBook>): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('ebooks')
            .insert({
                title: book.title,
                author: book.author,
                description: book.description,
                price_kes: book.priceKES,
                discount_price_kes: book.discountPriceKES,
                cover_image: book.coverImage,
                content: book.content,
                pdf_url: book.pdfUrl
            });

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error creating ebook:', error);
        return { success: false, error };
    }
};

export const updateEBook = async (id: string, updates: Partial<EBook>): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('ebooks')
            .update({
                title: updates.title,
                author: updates.author,
                description: updates.description,
                price_kes: updates.priceKES,
                discount_price_kes: updates.discountPriceKES,
                cover_image: updates.coverImage,
                content: updates.content,
                pdf_url: updates.pdfUrl
            })
            .eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error updating ebook:', error);
        return { success: false, error };
    }
};

export const deleteEBook = async (id: string): Promise<{ success: boolean; error?: any }> => {
    try {
        const { error } = await supabase
            .from('ebooks')
            .delete()
            .eq('id', id);

        if (error) throw error;
        return { success: true };
    } catch (error) {
        console.error('Error deleting ebook:', error);
        return { success: false, error };
    }
};
