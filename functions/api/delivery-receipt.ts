// Cloudflare Pages Function — the customer's copy of their courier receipt.
//
// Sent the moment the rider uploads it, so nobody has to forward a photograph
// through two WhatsApp conversations. The courier's charge is what the CUSTOMER
// paid at the counter — this is their record of it, not a bill from us.
//
// POST /api/delivery-receipt   { token, deliveryId }
//
// The rider's page sends only the rider's own link token and the job. The
// server looks the job up itself through delivery_receipt_recipient (the same
// check the rider page always used: the job must be on that rider's list) and
// builds the email from what is stored — the customer's address, the courier,
// the receipt photo. The photo must be one uploaded to our own receipts store,
// and every link points at this site. Nobody can use this to send a
// LegitGrinder email with their own picture or link to an address they pick.

interface Env { RESEND_API_KEY: string; }

// Both public by design (the anon key ships in the client bundle).
const SUPABASE_URL = 'https://okfrcfgcnjkindwbquic.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_g_SRjmEZGw7RHs4Kz24eZQ_qXebmnZ0';
const RECEIPTS_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/delivery-receipts/`;

const FROM = 'LegitGrinder <orders@legitgrinder.com>';
const LOGO = 'https://res.cloudinary.com/dsthpp4oj/image/upload/v1766830586/legitGrinder_PNG_3x-100_oikrja.jpg';
const esc = (s: any) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string));
const money = (n: number) => `KES ${Math.round(n || 0).toLocaleString('en-US')}`;

/**
 * Free text a customer typed (name, item, places) goes into the email as plain
 * words only: anything that looks like a web address is dropped, so nobody can
 * book a delivery just to get a link of theirs into a LegitGrinder email.
 */
export const plain = (s: any, max = 160): string => String(s ?? '')
    .replace(/\b(?:https?:\/\/|www\.)\S*/gi, '')
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|ke|info|biz|xyz|site|link|app|me|ly|top|online|shop|store|live|click|page|dev)\b\S*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, max);

/** Only a photo in this job's own folder of our receipts store. */
export const ownReceiptUrl = (url: any, deliveryId: string): string | undefined => {
    const u = String(url || '');
    if (!u.startsWith(`${RECEIPTS_PREFIX}${deliveryId}/`)) return undefined;
    if (/[\s"'<>]/.test(u) || u.includes('..')) return undefined;
    return u;
};

export async function handleDeliveryReceipt(
    request: Request,
    env: Env,
    fetcher: typeof fetch = fetch,
): Promise<Response> {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    const fail = (status: number, error: string) =>
        new Response(JSON.stringify({ success: false, error }), { status, headers: cors });
    try {
        const body = await request.json() as any;
        if (!env.RESEND_API_KEY) return fail(500, 'RESEND_API_KEY not set');
        const token = String(body?.token || '').trim().slice(0, 128);
        const deliveryId = String(body?.deliveryId || '').trim();
        if (!token || !/^[0-9a-f-]{36}$/i.test(deliveryId)) return fail(400, 'No job given');

        const look = await fetcher(`${SUPABASE_URL}/rest/v1/rpc/delivery_receipt_recipient`, {
            method: 'POST',
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ p_token: token, p_delivery_id: deliveryId }),
        });
        if (!look.ok) return fail(502, 'Could not check the job');
        const d = await look.json() as any;
        if (!d?.ok) return fail(403, 'That job is not on your list.');
        const to = String(d.email || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return fail(422, 'No email address on that job');

        // Everything below is from the stored job. Links are this site's own.
        const p = {
            customerName: plain(d.customerName, 120),
            item: plain(d.item, 200),
            courierName: plain(d.courierName, 80),
            parcelRef: plain(d.parcelRef, 80),
            parcelFeeKES: d.parcelFeeKES == null ? null : Number(d.parcelFeeKES),
            receiptUrl: ownReceiptUrl(d.receiptUrl, deliveryId),
            trackUrl: d.customerToken
                ? `${new URL(request.url).origin}/delivery/${encodeURIComponent(String(d.customerToken))}`
                : undefined,
        };

        const first = String(p.customerName || 'there').trim().split(/\s+/)[0];
        const html = `<!doctype html><html><body style="margin:0;background:#f4f5f4;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:560px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 10px 40px rgba(15,26,28,0.08);">
    <div style="height:6px;background:linear-gradient(90deg,#3D8593,#FF9900);"></div>
    <div style="padding:30px 34px 8px;">
      <img src="${LOGO}" width="42" height="42" style="border-radius:10px;vertical-align:middle;" alt="LegitGrinder"/>
      <span style="font-size:17px;font-weight:800;color:#0f1a1c;vertical-align:middle;margin-left:10px;">LegitGrinder</span>
    </div>
    <div style="padding:8px 34px 0;">
      <span style="display:inline-block;background:#16a34a;color:#fff;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;padding:6px 14px;border-radius:999px;">Handed to the courier</span>
      <h1 style="margin:15px 0 6px;font-size:21px;color:#0f1a1c;">Hi ${esc(first)}, here is your receipt</h1>
      <p style="margin:0 0 18px;color:#6b7677;font-size:14.5px;line-height:1.55;">
        Your${p.item ? ` <strong style="color:#0f1a1c;">${esc(p.item)}</strong>` : ' parcel'} has been handed to
        ${p.courierName ? `<strong style="color:#0f1a1c;">${esc(p.courierName)}</strong>` : 'the courier'}.
        Track it from here on with them.
      </p>

      <table width="100%" style="border-collapse:collapse;border-top:1px solid #eef0ef;">
        ${p.courierName ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;">Courier</td>
          <td style="padding:9px 0;font-size:13px;font-weight:700;color:#0f1a1c;text-align:right;">${esc(p.courierName)}</td></tr>` : ''}
        ${p.parcelRef ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;border-top:1px solid #eef0ef;">Reference</td>
          <td style="padding:9px 0;font-size:13px;font-weight:700;color:#0f1a1c;text-align:right;">${esc(p.parcelRef)}</td></tr>` : ''}
        ${p.parcelFeeKES != null ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;border-top:1px solid #eef0ef;">You paid the courier</td>
          <td style="padding:9px 0;font-size:15px;font-weight:800;color:#0f1a1c;text-align:right;">${money(p.parcelFeeKES)}</td></tr>` : ''}
      </table>

      ${p.receiptUrl ? `
      <div style="margin:20px 0 6px;">
        <p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;color:#9aa4a4;">The receipt</p>
        <a href="${esc(p.receiptUrl)}"><img src="${esc(p.receiptUrl)}" alt="Courier receipt" style="width:100%;border-radius:12px;border:1px solid #eef0ef;"/></a>
        <p style="margin:8px 0 0;font-size:11.5px;color:#9aa4a4;">Tap the image to open or download the full copy.</p>
      </div>` : ''}

      ${p.trackUrl ? `
      <div style="text-align:center;margin:24px 0 6px;">
        <a href="${esc(p.trackUrl)}" style="display:inline-block;border:2px solid #3D8593;color:#3D8593;text-decoration:none;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;padding:13px 30px;border-radius:999px;">View this delivery</a>
      </div>` : ''}
    </div>
    <div style="padding:22px 34px 30px;margin-top:14px;border-top:1px solid #eef0ef;text-align:center;">
      <p style="margin:0 0 4px;font-size:12px;color:#6b7677;font-weight:600;">LegitGrinder · Authenticity Guaranteed</p>
      <p style="margin:0;font-size:11px;color:#9aa4a4;">+254 791 873 538 &nbsp;·&nbsp; www.legitgrinder.com</p>
    </div>
  </div>
</body></html>`;

        const res = await fetcher('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${env.RESEND_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: FROM,
                to: [to],
                subject: `Your delivery receipt${p.courierName ? ` · ${p.courierName}` : ''} · LegitGrinder`,
                html,
            }),
        });
        const data = await res.json() as any;
        if (!res.ok) {
            return new Response(JSON.stringify({ success: false, error: data?.message || 'Send failed' }), { status: 502, headers: cors });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: cors });
    } catch (e: any) {
        return new Response(JSON.stringify({ success: false, error: e?.message }), { status: 500, headers: cors });
    }
}

export const onRequestPost: PagesFunction<Env> = async (context) =>
    handleDeliveryReceipt(context.request, context.env);
