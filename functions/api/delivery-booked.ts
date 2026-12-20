// Cloudflare Pages Function — the customer's own tracking link, emailed the
// moment they book a delivery.
//
// Their link used to live only on the screen in front of them: close the tab,
// switch phones, and the owner had to dig the link out of the dashboard and
// send it by hand. This is the copy that survives all of that.
//
// It is not a receipt and not a bill. The delivery fee named here is the one
// they agreed on the page and pay the rider at the door.
//
// POST /api/delivery-booked   { token }
//
// The page sends ONLY the booking's tracking token. Who it goes to, what it
// says and where the button points all come from the stored booking, through
// claim_delivery_booked_email (secure_customer_emails.sql): the address typed
// at booking, once per booking, within two hours. Nobody can use this to send
// a LegitGrinder email with their own link to an address of their choosing.

interface Env { RESEND_API_KEY: string; }

// Both public by design (the anon key ships in the client bundle).
const SUPABASE_URL = 'https://okfrcfgcnjkindwbquic.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_g_SRjmEZGw7RHs4Kz24eZQ_qXebmnZ0';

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

const REFUSALS: Record<string, [number, string]> = {
    missing: [400, 'No booking given'],
    no_match: [403, 'No booking to confirm (or it has no email)'],
    already_sent: [409, 'That booking was already emailed'],
    lookup_failed: [502, 'Could not check the booking'],
};

export async function handleDeliveryBooked(
    request: Request,
    env: Env,
    fetcher: typeof fetch = fetch,
): Promise<Response> {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    const refuse = (code: string) => {
        const [status, error] = REFUSALS[code] || REFUSALS.no_match;
        return new Response(JSON.stringify({ success: false, error, code }), { status, headers: cors });
    };
    try {
        const body = await request.json() as any;
        if (!env.RESEND_API_KEY) {
            return new Response(JSON.stringify({ success: false, error: 'RESEND_API_KEY not set' }), { status: 500, headers: cors });
        }
        const token = String(body?.token || '').trim().slice(0, 64);
        if (token.length < 12) return refuse('missing');

        const look = await fetcher(`${SUPABASE_URL}/rest/v1/rpc/claim_delivery_booked_email`, {
            method: 'POST',
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ p_token: token }),
        });
        if (!look.ok) return refuse('lookup_failed');
        const d = await look.json() as any;
        if (!d?.ok) return refuse(d?.error || 'no_match');
        const to = String(d.email || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return refuse('no_match');

        // Everything below is from the stored booking. Links are this site's own.
        const isParcelRow = d.deliveryType === 'parcel';
        const p = {
            customerName: plain(d.customerName, 120),
            item: plain(d.item, 200),
            reference: plain(d.reference, 60),
            deliveryType: d.deliveryType,
            courierName: plain(d.courierName, 80),
            dropLabel: isParcelRow
                ? [plain(d.courierName, 80), plain(d.receiverDestination, 80)].filter(Boolean).join(' → ')
                : [plain(d.dropBuilding, 80), plain(d.dropUnit, 30) && `House ${plain(d.dropUnit, 30)}`].filter(Boolean).join(' · '),
            feeKES: d.feeKES == null ? null : Number(d.feeKES),
            trackUrl: `${new URL(request.url).origin}/delivery/${encodeURIComponent(String(d.customerToken || token))}`,
        };

        const first = String(p.customerName || 'there').trim().split(/\s+/)[0] || 'there';
        const isParcel = p.deliveryType === 'parcel';
        // Doorstep and parcel are different promises — say the right one.
        const whatHappens = isParcel
            ? `A rider takes your${p.item ? ` <strong style="color:#0f1a1c;">${esc(p.item)}</strong>` : ' parcel'} to
               ${p.courierName ? `<strong style="color:#0f1a1c;">${esc(p.courierName)}</strong>` : 'the courier'} and photographs
               the receipt. It appears on your tracking page, and we email you a copy.`
            : `A rider brings your${p.item ? ` <strong style="color:#0f1a1c;">${esc(p.item)}</strong>` : ' order'} to the pin you
               dropped. Their name and how far off they are show on your tracking page as they go.`;

        const html = `<!doctype html><html><body style="margin:0;background:#f4f5f4;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:560px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 10px 40px rgba(15,26,28,0.08);">
    <div style="height:6px;background:linear-gradient(90deg,#3D8593,#FF9900);"></div>
    <div style="padding:30px 34px 8px;">
      <img src="${LOGO}" width="42" height="42" style="border-radius:10px;vertical-align:middle;" alt="LegitGrinder"/>
      <span style="font-size:17px;font-weight:800;color:#0f1a1c;vertical-align:middle;margin-left:10px;">LegitGrinder</span>
    </div>
    <div style="padding:8px 34px 0;">
      <span style="display:inline-block;background:#3D8593;color:#fff;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;padding:6px 14px;border-radius:999px;">Delivery booked</span>
      <h1 style="margin:15px 0 6px;font-size:21px;color:#0f1a1c;">Hi ${esc(first)}, your delivery is booked</h1>
      <p style="margin:0 0 18px;color:#6b7677;font-size:14.5px;line-height:1.55;">${whatHappens}</p>

      <table width="100%" style="border-collapse:collapse;border-top:1px solid #eef0ef;">
        ${p.reference ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;">Order</td>
          <td style="padding:9px 0;font-size:13px;font-weight:700;color:#0f1a1c;text-align:right;">${esc(p.reference)}</td></tr>` : ''}
        ${p.dropLabel ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;border-top:1px solid #eef0ef;">Going to</td>
          <td style="padding:9px 0;font-size:13px;font-weight:700;color:#0f1a1c;text-align:right;">${esc(p.dropLabel)}</td></tr>` : ''}
        ${p.feeKES != null ? `<tr><td style="padding:9px 0;font-size:13px;color:#6b7677;border-top:1px solid #eef0ef;">Delivery fee
          <span style="display:block;font-size:11.5px;color:#9aa4a4;">Paid to the rider on delivery — cash or M-Pesa</span></td>
          <td style="padding:9px 0;font-size:15px;font-weight:800;color:#0f1a1c;text-align:right;">${money(p.feeKES)}</td></tr>` : ''}
      </table>

      <div style="text-align:center;margin:24px 0 6px;">
        <a href="${esc(p.trackUrl)}" style="display:inline-block;background:#0f1a1c;color:#fff;text-decoration:none;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;padding:14px 32px;border-radius:999px;">Track your order</a>
      </div>
      <p style="margin:6px 0 0;font-size:11.5px;color:#9aa4a4;text-align:center;">
        Keep this email — the link above is your delivery, and it works on any device.
      </p>
      ${isParcel ? `<p style="margin:14px 0 0;font-size:12.5px;color:#6b7677;line-height:1.5;">
        Whatever the courier charges to send it onward is paid by you at their counter. The rider only records it.
      </p>` : ''}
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
                subject: `Your delivery is booked${p.reference ? ` · ${p.reference}` : ''} · LegitGrinder`,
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
    handleDeliveryBooked(context.request, context.env);
