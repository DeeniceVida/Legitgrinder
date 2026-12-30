import React, { useState } from 'react';
import { PaperPlaneTilt, CircleNotch, CheckCircle } from '@phosphor-icons/react';
import { joinNewsletter } from '../services/newsletter';
import { WHATSAPP_NUMBER } from '../constants';

/**
 * The footer sign-up box. It used to open WhatsApp with a typed-out message and
 * save nothing, so anyone who didn't press send there was lost. Now it saves
 * the address itself, and WhatsApp is only the way out if saving fails.
 */
const NewsletterSignup: React.FC = () => {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'done' | 'failed'>('idle');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === 'saving') return;
    setState('saving');
    setState(await joinNewsletter(email) ? 'done' : 'failed');
  };

  const whatsappText = encodeURIComponent(
    `Hi LegitGrinder! Please add me to your newsletter for price drops & import tips. My email: ${email.trim()}`);

  return (
    <div className="max-w-sm">
      <p className="eyebrow text-white/40 mb-4">Get price drops &amp; import tips</p>

      {state !== 'done' && (
        <form className="flex" onSubmit={submit}>
          <label htmlFor="newsletter_email" className="sr-only">Email address</label>
          <input
            id="newsletter_email"
            name="newsletter_email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={e => { setEmail(e.target.value); if (state === 'failed') setState('idle'); }}
            placeholder="Your email address"
            className="flex-1 min-w-0 bg-white/5 border border-white/15 rounded-l-full px-6 py-4 text-sm placeholder:text-white/30 focus:bg-white/10 transition-colors"
          />
          <button
            type="submit"
            disabled={state === 'saving'}
            aria-label="Subscribe"
            className="bg-[#FF9900] hover:bg-[#e68a00] disabled:opacity-60 transition-colors rounded-r-full px-6 flex items-center justify-center"
          >
            {state === 'saving'
              ? <CircleNotch size={18} weight="bold" className="animate-spin" />
              : <PaperPlaneTilt size={18} weight="fill" />}
          </button>
        </form>
      )}

      <div role="status" className="text-sm">
        {state === 'done' && (
          <p className="flex items-start gap-3 text-white/80 leading-relaxed">
            <CheckCircle size={22} weight="fill" className="text-[#FF9900] shrink-0" />
            <span>You’re on the list. We’ll email <strong className="font-bold text-white break-all">{email.trim()}</strong> when there’s something worth knowing.</span>
          </p>
        )}
        {state === 'failed' && (
          <p className="mt-3 text-white/70 leading-relaxed">
            That didn’t save.{' '}
            <a href={`https://wa.me/${WHATSAPP_NUMBER}?text=${whatsappText}`} target="_blank" rel="noopener noreferrer"
              className="text-[#FF9900] font-bold underline underline-offset-4">Join on WhatsApp instead</a>
          </p>
        )}
      </div>

      {(state === 'idle' || state === 'saving') && (
        <p className="mt-3 text-xs text-white/40">Offers and tips by email. Leave any time.</p>
      )}
    </div>
  );
};

export default NewsletterSignup;
