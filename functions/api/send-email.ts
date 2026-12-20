// Cloudflare Pages Function — sends branded invoice/receipt emails via Resend.
// Runs server-side (RESEND_API_KEY never reaches the browser).
// Available at POST /api/send-email once deployed.
//
// REQUIRED: add RESEND_API_KEY to Cloudflare Pages → Settings → Environment variables.
//
// Two ways in, and only two:
//
//   1. The signed-in ADMIN (Authorization: Bearer <session token>) sends any
//      invoice or receipt, to anyone, with a PDF — the dashboard and the
//      Receipts tab. Same isAdmin check as notify-rider.ts and tax-advisor.ts.
//
//   2. A PUBLIC page (pay link, shop checkout, group-buy deposit) asks only
//      { source, number, reference }: "the receipt for this payment". Nothing
//      else it sends is used. The claim_receipt_email function
//      (secure_customer_emails.sql) returns the STORED email, name and amounts,
//      and only when that payment reference is on that order; each reference
//      gets one receipt. No PDF on this path — a page could forge one.
//
// Anything else is refused, so nobody can send a genuine-looking LegitGrinder
// invoice with their own pay details to a customer.

interface Env {
    RESEND_API_KEY: string;
}

// Both public by design — the anon key is a *publishable* key and already
// ships inside the client bundle (same as notify-rider.ts).
const SUPABASE_URL = 'https://okfrcfgcnjkindwbquic.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_g_SRjmEZGw7RHs4Kz24eZQ_qXebmnZ0';

/** What a public page may send. Everything else in the body is ignored. */
interface ReceiptRequest {
    source: 'invoice' | 'group';
    number: string;
    reference: string;
}

interface LineItem { name: string; quantity?: number; priceKES?: number; }

interface EmailPayload {
    to: string;
    kind: 'receipt' | 'invoice';        // receipt = payment confirmation; invoice = bill / request to pay
    invoiceNumber: string;
    clientName: string;
    productName?: string;
    items?: LineItem[];
    currency?: string;                  // default KES
    totalKES: number;
    amountPaidKES?: number;
    balanceKES?: number;
    reference?: string;
    payUrl?: string;                    // for invoices with an outstanding balance
    trackUrl?: string;                  // deep link that auto-tracks this order
    deliveryNote?: string;              // where it is going, or any condition of the sale
    attachment?: { filename: string; content: string };  // base64 PDF (no data: prefix)
}

/**
 * Kept in step with PAY_DETAILS in constants.ts, which this file cannot
 * import — Cloudflare bundles Pages Functions separately. Change both.
 */
const PAY_DETAILS = { paybill: '542542', account: '02309134826150' };

const LOGO = 'https://res.cloudinary.com/dsthpp4oj/image/upload/v1766830586/legitGrinder_PNG_3x-100_oikrja.jpg';
// Replies go to invoices@legitgrinder.com itself (forwarded to the owner's inbox
// by Cloudflare Email Routing), so customers only ever see the business address.
const FROM = 'LegitGrinder <invoices@legitgrinder.com>';

const money = (n: number, cur = 'KES') => `${cur} ${Math.round(n).toLocaleString('en-US')}`;
const esc = (s: string) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string));

export function buildHtml(p: EmailPayload): string {
    const cur = p.currency || 'KES';
    const paid = p.amountPaidKES ?? (p.kind === 'receipt' ? p.totalKES : 0);
    const balance = p.balanceKES ?? Math.max((p.totalKES || 0) - paid, 0);
    const isReceipt = p.kind === 'receipt';
    const fullyPaid = balance <= 0;

    // Amount is the LINE total, not the unit price — beside a Qty column, a
    // unit price makes "2 · KES 5,000" sit under a KES 10,000 total and invites
    // the customer to query the invoice.
    const rows = (p.items && p.items.length
        ? p.items.map((it) => ({ name: it.name, qty: it.quantity || 1, amt: (it.priceKES || 0) * (it.quantity || 1) }))
        : [{ name: p.productName || 'Order', qty: 1, amt: p.totalKES || 0 }]
    ).map((r) => `
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eef0ef;font-size:14px;color:#1a2223;">${esc(r.name)}</td>
        <td style="padding:12px 0;border-bottom:1px solid #eef0ef;font-size:14px;color:#6b7677;text-align:center;">${r.qty}</td>
        <td style="padding:12px 0;border-bottom:1px solid #eef0ef;font-size:14px;color:#1a2223;text-align:right;font-weight:700;">${r.amt ? money(r.amt, cur) : 'TBD'}</td>
      </tr>`).join('');

    const heroLabel = isReceipt ? (fullyPaid ? 'Payment Received' : 'Deposit Received') : 'Invoice';
    const heroSub = isReceipt
        ? (fullyPaid ? 'Your payment is complete — thank you!' : 'Thank you. Here is your payment summary.')
        : 'Here are your order details and how to pay.';

    return `<!doctype html><html><body style="margin:0;background:#f4f5f4;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:600px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 10px 40px rgba(15,26,28,0.08);">
    <div style="height:6px;background:linear-gradient(90deg,#3D8593,#FF9900);"></div>
    <div style="padding:32px 36px 8px;">
      <table width="100%"><tr>
        <td style="vertical-align:middle;">
          <img src="${LOGO}" width="44" height="44" style="border-radius:10px;vertical-align:middle;" alt="LegitGrinder"/>
          <span style="font-size:18px;font-weight:800;color:#0f1a1c;vertical-align:middle;margin-left:10px;">LegitGrinder</span>
        </td>
        <td style="text-align:right;vertical-align:middle;">
          <span style="display:inline-block;background:#0f1a1c;color:#fff;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;padding:6px 14px;border-radius:999px;">${esc(heroLabel)}</span>
        </td>
      </tr></table>
    </div>

    <div style="padding:16px 36px 0;">
      <h1 style="margin:8px 0 4px;font-size:22px;color:#0f1a1c;">Hi ${esc(p.clientName || 'there')},</h1>
      <p style="margin:0 0 20px;color:#6b7677;font-size:14px;">${esc(heroSub)}</p>

      <table width="100%" style="margin-bottom:8px;">
        <tr>
          <td style="font-size:11px;color:#9aa4a4;text-transform:uppercase;letter-spacing:1px;">Invoice</td>
          <td style="font-size:11px;color:#9aa4a4;text-transform:uppercase;letter-spacing:1px;text-align:right;">Date</td>
        </tr>
        <tr>
          <td style="font-size:15px;font-weight:800;color:#0f1a1c;">${esc(p.invoiceNumber)}</td>
          <td style="font-size:15px;font-weight:800;color:#0f1a1c;text-align:right;">${new Date().toLocaleDateString('en-GB')}</td>
        </tr>
      </table>

      <table width="100%" style="border-collapse:collapse;margin-top:16px;">
        <thead><tr>
          <th style="text-align:left;font-size:10px;color:#9aa4a4;text-transform:uppercase;letter-spacing:1px;padding-bottom:8px;border-bottom:2px solid #0f1a1c;">Item</th>
          <th style="text-align:center;font-size:10px;color:#9aa4a4;text-transform:uppercase;letter-spacing:1px;padding-bottom:8px;border-bottom:2px solid #0f1a1c;">Qty</th>
          <th style="text-align:right;font-size:10px;color:#9aa4a4;text-transform:uppercase;letter-spacing:1px;padding-bottom:8px;border-bottom:2px solid #0f1a1c;">Amount</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>

      <table width="100%" style="margin-top:20px;">
        <tr><td style="font-size:13px;color:#6b7677;padding:4px 0;">Total</td><td style="font-size:14px;font-weight:700;color:#0f1a1c;text-align:right;">${money(p.totalKES || 0, cur)}</td></tr>
        ${paid > 0 ? `<tr><td style="font-size:13px;color:#6b7677;padding:4px 0;">Amount Paid</td><td style="font-size:14px;font-weight:700;color:#3D8593;text-align:right;">${money(paid, cur)}</td></tr>` : ''}
        <tr><td style="font-size:14px;font-weight:800;color:#0f1a1c;padding:10px 0 0;border-top:1px solid #eef0ef;">${fullyPaid ? 'Balance' : 'Balance Due'}</td>
            <td style="font-size:18px;font-weight:900;text-align:right;padding:10px 0 0;border-top:1px solid #eef0ef;color:${fullyPaid ? '#16a34a' : '#ef4444'};">${money(balance, cur)}</td></tr>
      </table>

      ${p.reference ? `<p style="margin:16px 0 0;font-size:12px;color:#9aa4a4;">Reference: ${esc(p.reference)}</p>` : ''}

      ${p.deliveryNote ? `
      <div style="margin:20px 0 0;background:#f2f8f8;border:1px solid #d8e8e8;border-radius:12px;padding:14px 18px;">
        <div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:1.5px;color:#3D8593;margin-bottom:4px;">Delivery</div>
        <div style="font-size:13px;color:#3f4a4b;line-height:1.6;">${esc(p.deliveryNote)}</div>
      </div>` : ''}

      ${(!fullyPaid && p.payUrl) ? `
      <div style="text-align:center;margin:28px 0 8px;">
        <a href="${esc(p.payUrl)}" style="display:inline-block;background:#0f1a1c;color:#fff;text-decoration:none;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;padding:14px 32px;border-radius:999px;">${isReceipt ? 'Pay Balance' : 'Pay Now'} — ${money(balance, cur)}</a>
      </div>` : ''}

      ${!fullyPaid ? `
      <div style="margin:22px 0 4px;background:#f2f8f8;border:1px solid #d8e8e8;border-radius:12px;padding:16px 20px;">
        <div style="font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#3D8593;margin-bottom:10px;">Or pay by M-Pesa</div>
        <table style="border-collapse:collapse;">
          <tr>
            <td style="font-size:13px;color:#6b7677;padding:3px 16px 3px 0;">Paybill</td>
            <td style="font-size:17px;font-weight:800;color:#0f1a1c;letter-spacing:1px;">${esc(PAY_DETAILS.paybill)}</td>
          </tr>
          <tr>
            <td style="font-size:13px;color:#6b7677;padding:3px 16px 3px 0;">Account number</td>
            <td style="font-size:17px;font-weight:800;color:#0f1a1c;letter-spacing:1px;">${esc(PAY_DETAILS.account)}</td>
          </tr>
        </table>
        <div style="font-size:12px;color:#6b7677;margin-top:10px;line-height:1.55;">
          Please quote <strong style="color:#0f1a1c;">${esc(p.invoiceNumber)}</strong> and send us the M-Pesa
          message, so we can match your payment to this order.
        </div>
      </div>` : ''}

      ${p.trackUrl ? `
      <div style="text-align:center;margin:20px 0 4px;">
        <a href="${esc(p.trackUrl)}" style="display:inline-block;border:2px solid #3D8593;color:#3D8593;text-decoration:none;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;padding:12px 30px;border-radius:999px;">📦 Track Your Order</a>
      </div>` : ''}

      <div style="margin:24px 0 4px;background:#fff8ed;border:1px solid #fde4bf;border-radius:12px;padding:14px 18px;">
        <p style="margin:0;font-size:12px;color:#a86b12;line-height:1.5;">⏱️ <strong>Order processing:</strong> orders are placed <strong>1 business day after payment is confirmed</strong> — the time it takes for funds to settle. We'll keep you updated the whole way.</p>
      </div>
    </div>

    <div style="padding:24px 36px 32px;margin-top:16px;border-top:1px solid #eef0ef;text-align:center;">
      <p style="margin:0 0 4px;font-size:12px;color:#6b7677;font-weight:600;">LegitGrinder · Authenticity Guaranteed</p>
      <p style="margin:0;font-size:11px;color:#9aa4a4;">+254 791 873 538 &nbsp;·&nbsp; www.legitgrinder.com &nbsp;·&nbsp; Reply to this email to reach us</p>
    </div>
  </div>
</body></html>`;
}

const isAdmin = async (jwt: string, fetcher: typeof fetch = fetch): Promise<boolean> => {
    try {
        const me = await fetcher(`${SUPABASE_URL}/auth/v1/user`, {
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` },
        });
        if (!me.ok) return false;
        const user = await me.json() as { id?: string };
        if (!user?.id) return false;
        const prof = await fetcher(
            `${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=role`,
            { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` } },
        );
        if (!prof.ok) return false;
        const rows = await prof.json() as Array<{ role?: string }>;
        return rows?.[0]?.role === 'admin';
    } catch {
        return false;
    }
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turn a public receipt request into a full payload built ONLY from the stored
 * record. Returns null with a reason when the database says no.
 * Links point at the site that served this function, never at one the caller names.
 */
export async function receiptFromRecord(
    req: ReceiptRequest,
    origin: string,
    fetcher: typeof fetch = fetch,
): Promise<{ payload?: EmailPayload; error?: string }> {
    const res = await fetcher(`${SUPABASE_URL}/rest/v1/rpc/claim_receipt_email`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_source: req.source, p_number: req.number, p_reference: req.reference }),
    });
    if (!res.ok) return { error: 'lookup_failed' };
    const d = await res.json() as any;
    if (!d?.ok) return { error: d?.error || 'no_match' };
    if (!EMAIL_RE.test(String(d.email || ''))) return { error: 'no_email' };

    const total = Number(d.totalKES) || 0;
    const paid = Math.min(Number(d.amountPaidKES) || 0, total || Infinity);
    const balance = Math.max(total - paid, 0);
    const qty = Math.max(Number(d.quantity) || 1, 1);
    const number = String(d.number);
    const enc = encodeURIComponent(number);

    return {
        payload: {
            to: String(d.email),
            kind: 'receipt',
            invoiceNumber: number,
            clientName: d.clientName || '',
            productName: d.productName || undefined,
            // One line: the stored product × quantity, priced so it adds up to the total.
            items: [{ name: d.productName || 'Order', quantity: qty, priceKES: total / qty }],
            currency: d.currency || 'KES',
            totalKES: total,
            amountPaidKES: paid,
            balanceKES: balance,
            reference: req.reference,
            payUrl: balance > 0
                ? (req.source === 'group' ? `${origin}/group/pay/${enc}` : `${origin}/pay/${enc}`)
                : undefined,
            trackUrl: req.source === 'invoice' ? `${origin}/tracking?id=${enc}` : undefined,
        },
    };
}

const REFUSALS: Record<string, [number, string]> = {
    missing: [400, 'Missing order number or payment reference'],
    bad_source: [400, 'Unknown order type'],
    no_match: [403, 'That payment is not on that order'],
    no_email: [422, 'No email address on that order'],
    already_sent: [409, 'The receipt for that payment was already sent'],
    lookup_failed: [502, 'Could not check the order'],
};

export async function handleSendEmail(
    request: Request,
    env: Env,
    fetcher: typeof fetch = fetch,
): Promise<Response> {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
    try {
        if (!env.RESEND_API_KEY) {
            return reply({ success: false, error: 'RESEND_API_KEY not set in Cloudflare env' }, 500);
        }
        const body = await request.json() as any;
        const jwt = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '').trim();

        let p: EmailPayload;
        let attach = false;
        if (jwt) {
            // A token that is not an admin's is refused outright — it never
            // falls through to the public path with a forged body.
            if (!(await isAdmin(jwt, fetcher))) return reply({ success: false, error: 'Not authorised.' }, 401);
            p = body as EmailPayload;
            if (!p?.to || !p?.invoiceNumber) {
                return reply({ success: false, error: 'Missing recipient or invoice number' }, 400);
            }
            attach = true;
        } else if (body?.source && body?.number && body?.reference) {
            const req: ReceiptRequest = {
                source: String(body.source) as ReceiptRequest['source'],   // the database refuses anything else
                number: String(body.number).slice(0, 80),
                reference: String(body.reference).slice(0, 120),
            };
            const { payload, error } = await receiptFromRecord(req, new URL(request.url).origin, fetcher);
            if (!payload) {
                const [status, msg] = REFUSALS[error || 'no_match'] || REFUSALS.no_match;
                return reply({ success: false, error: msg, code: error }, status);
            }
            p = payload;
        } else {
            return reply({ success: false, error: 'Not authorised.' }, 401);
        }

        const subject = (p.kind === 'receipt' ? 'Payment Receipt' : 'Your Invoice') + ` · ${p.invoiceNumber} · LegitGrinder`;

        const emailBody: any = { from: FROM, to: [p.to], subject, html: buildHtml(p) };
        if (attach && p.attachment?.content && p.attachment?.filename) {
            emailBody.attachments = [{ filename: p.attachment.filename, content: p.attachment.content }];
        }

        const res = await fetcher('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(emailBody),
        });
        const data = await res.json() as any;
        if (!res.ok) {
            return reply({ success: false, error: data?.message || 'Resend send failed' }, 502);
        }
        // Never echo the stored address: the page already knows the one it typed.
        return reply({ success: true, id: data?.id });
    } catch (err: any) {
        return reply({ success: false, error: err.message }, 500);
    }
}

export const onRequestPost: PagesFunction<Env> = async (context) =>
    handleSendEmail(context.request, context.env);
