import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Storefront, Coins, Clock, Handshake } from '@phosphor-icons/react';
import LegacyConsultation from './Consultation';
import ConsultationBooking from '../components/ConsultationBooking';
import { fetchBookingSettings } from '../services/bookings';
import { BookingSettings } from '../utils/bookings';
import { Reveal } from '../components/Motion';

/**
 * /consultation — decides which page a visitor gets.
 *
 * While the owner's "Paid in-person consultations" switch is OFF (as it ships),
 * this renders the existing request form, untouched. Switched ON — or for a
 * visitor holding an invite code — it renders the paid booking flow. `?preview=bookings` shows the new flow early so it can be
 * checked before launch; the database still refuses the booking unless the
 * visitor is a signed-in admin.
 *
 * The existing page is imported, not edited, so turning the switch back off
 * restores exactly what was there.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;

const ConsultationGate: React.FC<{ onSubmit?: (c: any) => void }> = () => {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const preview = params.get('preview') === 'bookings';
  /**
   * A link he sent one client while bookings are still off. The page shows
   * the booking flow; whether the code is GOOD is decided in the database,
   * which refuses anyone whose code does not match.
   */
  const invite = (params.get('invite') || '').trim();
  /**
   * What he already knows this client wants, carried in the link so they are
   * not asked to retype a conversation the two of them have already had.
   */
  const prefill = {
    products: (params.get('item') || '').trim(),
    quantity: (params.get('qty') || '').trim(),
    budget: (params.get('budget') || '').trim(),
  };
  const [settings, setSettings] = useState<BookingSettings | null>(null);
  /**
   * Terms first, booking second. He sends this link so a client can read what
   * the fee is and what happens to it; putting a calendar in front of that
   * asks for money before the person has agreed to anything.
   */
  const [ready, setReady] = useState(false);
  const bookRef = useRef<HTMLDivElement>(null);
  const startBooking = () => {
    setReady(true);
    requestAnimationFrame(() => bookRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  useEffect(() => { fetchBookingSettings().then(setSettings); }, []);

  // Hold the layout for the moment it takes to read one settings row, so a
  // visitor never sees the old page flash and then swap.
  if (!settings) return <div className="bg-brand-bg min-h-screen" />;

  if (!settings.consultationsEnabled && !preview && !invite) return <LegacyConsultation />;

  const points = [
    { icon: <Coins size={24} weight="duotone" className="text-[#3D8593]" />, title: `${money(settings.consultationFeeKes)} to book the meeting`, body: `Come to the meeting and it comes off your order in full, if you order within ${settings.consultationCreditDays} days. It holds the time, so it is never refunded.` },
    { icon: <Storefront size={24} weight="duotone" className="text-[#FF9900]" />, title: 'In person, in Nairobi', body: 'We agree somewhere that suits you both and confirm it on WhatsApp once your meeting is booked.' },
    { icon: <Clock size={24} weight="duotone" className="text-[#3D8593]" />, title: 'Days the founder is in Nairobi', body: 'Pick a highlighted date on the calendar. Meetings run back to back, so the best times go first.' },
    { icon: <Handshake size={24} weight="duotone" className="text-[#FF9900]" />, title: 'Leave with a plan', body: 'Suppliers, landed cost, lead time and the risks — for exactly what you want to import.' },
  ];

  return (
    <div className="bg-brand-bg min-h-screen pt-36 pb-28 px-4 md:px-6">
      <div className="max-w-7xl mx-auto grid lg:grid-cols-2 gap-12 lg:gap-16 items-start">
        <Reveal>
          <div className="lg:pt-6">
            <p className="eyebrow text-[#3D8593] mb-4">In-person strategy meeting</p>
            <h1 className="text-4xl md:text-6xl font-bold tracking-tighter mb-6 leading-[1.02]">
              Sit down with <span className="heading-accent italic font-light text-[#3D8593]">the founder.</span>
            </h1>
            <p className="text-gray-500 font-light text-lg leading-relaxed mb-10 max-w-lg">
              A one-on-one meeting to plan your procurement properly — what to buy, where from, what it will really
              cost landed in Nairobi, and how long it takes.
            </p>
            <div className="space-y-4">
              {points.map(p => (
                <div key={p.title} className="flex gap-5 items-center p-5 rounded-2xl bg-white border border-gray-100">
                  <div className="w-14 h-14 rounded-2xl bg-neutral-50 flex items-center justify-center shrink-0">{p.icon}</div>
                  <div>
                    <p className="font-bold text-gray-900">{p.title}</p>
                    <p className="text-sm text-gray-500 font-light">{p.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Reveal>
        <Reveal delay={130}>
          <div ref={bookRef} className="scroll-mt-28">
            {ready ? (
              <ConsultationBooking
                settings={settings}
                preview={preview && !settings.consultationsEnabled}
                invite={invite}
                prefill={prefill}
              />
            ) : (
              /* What he is agreeing to, before anything asks him for money. */
              <div className="bg-white rounded-[1.75rem] border border-gray-100 shadow-sm p-7 md:p-9">
                <p className="eyebrow text-[#3D8593] mb-3">Before you book</p>
                <h2 className="text-2xl md:text-3xl font-bold tracking-tight mb-6">
                  What it costs, and what happens to it.
                </h2>

                <dl className="space-y-4 mb-7">
                  {[
                    ['You pay', `${money(settings.consultationFeeKes)} to hold your time, by card or M-Pesa.`],
                    ['You get it back', `Come to the meeting, then order within ${settings.consultationCreditDays} days, and the full ${money(settings.consultationFeeKes)} comes off what you pay.`],
                    ['If you do not turn up', 'The fee is gone — not refunded, and not credited against a later order. That is what keeps the time yours rather than someone else’s.'],
                    ['If you come but do not order', 'The fee is not refunded. You keep the plan we worked out.'],
                    ['Where', 'Somewhere in Nairobi that suits us both. We agree it on WhatsApp once your time is booked.'],
                    ['How long', 'About an hour and a half, one to one.'],
                  ].map(([k, v]) => (
                    <div key={k} className="flex flex-col sm:flex-row sm:gap-5">
                      <dt className="text-[10px] font-black uppercase tracking-widest text-gray-400 sm:w-40 shrink-0 pt-1">{k}</dt>
                      <dd className="text-[14px] text-gray-700 font-light leading-relaxed">{v}</dd>
                    </div>
                  ))}
                </dl>

                <button
                  onClick={startBooking}
                  className="w-full h-14 rounded-full bg-[#0f1a1c] text-white font-black uppercase text-[11px] tracking-widest hover:bg-[#3D8593] transition-colors"
                >
                  That works — pick a date
                </button>
                <p className="text-[11px] text-gray-400 font-medium text-center mt-3">
                  Nothing is charged until you choose a time and confirm.
                </p>
              </div>
            )}
          </div>
        </Reveal>
      </div>
    </div>
  );
};

export default ConsultationGate;
