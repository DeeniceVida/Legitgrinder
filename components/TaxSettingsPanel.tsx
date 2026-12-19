import React, { useState } from 'react';
import { DEFAULT_TAX_SETTINGS, TaxBand, TaxSettings, kraPinError, normaliseKraPin } from '../utils/taxEngine';

/**
 * Every rate the tax maths uses, editable — each Finance Act can move them.
 * Rates are typed as percentages (10 = 10%) and stored as fractions.
 */

const TaxSettingsPanel: React.FC<{
  settings: TaxSettings;
  canSave: boolean;
  onSave: (s: TaxSettings) => Promise<void>;
}> = ({ settings, canSave, onSave }) => {
  const toForm = (s: TaxSettings) => ({
    bands: s.bands.map(b => ({ upTo: b.upTo == null ? '' : String(b.upTo), rate: String(+(b.rate * 100).toFixed(4)) })),
    personalRelief: String(s.personalRelief),
    totRate: String(+(s.totRate * 100).toFixed(4)),
    totLower: String(s.totLower),
    totUpper: String(s.totUpper),
    pass: s.treatDisbursementsAsPassThrough,
    usdKshRate: String(s.usdKshRate),
    rmbKshRate: String(s.rmbKshRate),
    airRateUsdPerKg: String(s.airRateUsdPerKg),
    seaRateKshPerCbm: String(s.seaRateKshPerCbm),
    setAsideSoFarKsh: String(s.setAsideSoFarKsh),
    etimsStartDate: s.etimsStartDate,
    ownerKraPin: s.ownerKraPin || '',
  });
  const [f, setF] = useState(() => toForm(settings));
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const num = (v: string) => Number(String(v).replace(/[, ]/g, ''));

  const save = async () => {
    setErr(''); setMsg('');
    const pinErr = kraPinError(f.ownerKraPin);
    if (pinErr) return setErr(`Your KRA PIN: ${pinErr}`);
    const bands: TaxBand[] = f.bands.map((b, i) => ({
      upTo: i === f.bands.length - 1 && b.upTo === '' ? null : num(b.upTo),
      rate: num(b.rate) / 100,
    }));
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      if (!Number.isFinite(b.rate) || b.rate < 0 || b.rate > 1) return setErr(`Band ${i + 1}: the rate must be between 0 and 100%.`);
      if (b.upTo != null && (!Number.isFinite(b.upTo) || b.upTo <= 0)) return setErr(`Band ${i + 1}: "up to" must be a number of shillings.`);
      if (i > 0 && b.upTo != null && bands[i - 1].upTo != null && b.upTo <= (bands[i - 1].upTo as number))
        return setErr(`Band ${i + 1} must go higher than band ${i}.`);
      if (b.upTo == null && i !== bands.length - 1) return setErr('Only the last band can have no top.');
    }
    const s: TaxSettings = {
      bands,
      personalRelief: num(f.personalRelief),
      totRate: num(f.totRate) / 100,
      totLower: num(f.totLower),
      totUpper: num(f.totUpper),
      treatDisbursementsAsPassThrough: f.pass,
      usdKshRate: num(f.usdKshRate),
      rmbKshRate: num(f.rmbKshRate),
      airRateUsdPerKg: num(f.airRateUsdPerKg),
      seaRateKshPerCbm: num(f.seaRateKshPerCbm),
      setAsideSoFarKsh: num(f.setAsideSoFarKsh),
      etimsStartDate: f.etimsStartDate,
      ownerKraPin: normaliseKraPin(f.ownerKraPin),
    };
    const bad = Object.entries(s).find(([k, v]) => typeof v === 'number' && (!Number.isFinite(v) || v < 0));
    if (bad) return setErr(`"${bad[0]}" needs a number.`);
    if (s.totUpper <= s.totLower) return setErr('The TOT upper limit must be above the lower one.');
    setBusy(true);
    try { await onSave(s); setF(prev => ({ ...prev, ownerKraPin: s.ownerKraPin })); setMsg('Saved. Every figure above now uses these.'); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const field = 'mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800';
  const lab = 'text-[10px] font-black uppercase tracking-wider text-gray-400';
  const box = (k: keyof typeof f, label: string, type = 'text') => (
    <label><span className={lab}>{label}</span>
      <input type={type} inputMode={type === 'text' ? 'decimal' : undefined} className={field}
        value={f[k] as string} onChange={e => setF({ ...f, [k]: e.target.value })} /></label>
  );

  const pinErr = kraPinError(f.ownerKraPin);

  return (
    <div className="space-y-5">
      <div className="bg-neutral-50 rounded-2xl p-4">
        <label className="block max-w-xs"><span className={lab}>Your KRA PIN</span>
          <input className={`${field} font-mono tracking-wider uppercase ${pinErr ? 'border-red-300' : ''}`} value={f.ownerKraPin}
            onChange={e => setF({ ...f, ownerKraPin: e.target.value })} placeholder="A000000000X" maxLength={14} autoComplete="off" spellCheck={false} />
        </label>
        {pinErr
          ? <p className="text-[11px] font-bold text-red-600 mt-1">{pinErr}</p>
          : <p className="text-[11px] text-gray-500 mt-1 leading-snug">Shown next to every "eTIMS invoice with my PIN" check so you can compare it with the receipt. Kept in your dashboard's private database — only you can see it.</p>}
      </div>

      <label className="flex items-start gap-3 bg-neutral-50 rounded-2xl p-4 cursor-pointer">
        <input type="checkbox" className="mt-1" checked={f.pass} onChange={e => setF({ ...f, pass: e.target.checked })} />
        <span>
          <span className="block text-[12px] font-black text-gray-800">Client money passes through (agent orders count only my fees)</span>
          <span className="block text-[11px] text-gray-500 mt-0.5 leading-snug">
            ON: on an agent order, the item cost and shipping are the client's money, so only your fee is income and turnover.
            OFF: everything the client paid counts as turnover. Confirm which is right with your accountant.
          </span>
        </span>
      </label>

      <div>
        <p className={lab}>Income tax bands (yearly, cumulative)</p>
        <div className="mt-2 space-y-2">
          {f.bands.map((b, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
              <input className={field.replace('mt-1 ', '')} placeholder={i === f.bands.length - 1 ? 'no top' : 'up to'}
                value={b.upTo} onChange={e => setF({ ...f, bands: f.bands.map((x, j) => j === i ? { ...x, upTo: e.target.value } : x) })} />
              <div className="flex items-center gap-1">
                <input className={field.replace('mt-1 ', '')} value={b.rate}
                  onChange={e => setF({ ...f, bands: f.bands.map((x, j) => j === i ? { ...x, rate: e.target.value } : x) })} />
                <span className="text-[12px] font-bold text-gray-400">%</span>
              </div>
              <button disabled={f.bands.length <= 1} onClick={() => setF({ ...f, bands: f.bands.filter((_, j) => j !== i) })}
                className="text-[11px] font-black text-red-400 px-2 disabled:opacity-30">Remove</button>
            </div>
          ))}
          <button onClick={() => setF({ ...f, bands: [...f.bands, { upTo: '', rate: '' }] })}
            className="text-[11px] font-black text-[#3D8593]">+ Add band</button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {box('personalRelief', 'Personal relief / year')}
        {box('totRate', 'TOT rate %')}
        {box('totLower', 'TOT applies above')}
        {box('totUpper', 'TOT applies up to')}
        {box('usdKshRate', 'KES per USD')}
        {box('rmbKshRate', 'KES per RMB')}
        {box('airRateUsdPerKg', 'Air freight USD/kg')}
        {box('seaRateKshPerCbm', 'Sea freight KES/CBM')}
        {box('setAsideSoFarKsh', 'Already set aside for tax')}
        {box('etimsStartDate', 'eTIMS registered on', 'date')}
      </div>

      {err && <p className="text-[12px] font-bold text-red-600">{err}</p>}
      {msg && <p className="text-[12px] font-bold text-emerald-600">{msg}</p>}
      {!canSave && <p className="text-[12px] font-bold text-[#c77700]">Saving switches on once add_tax_tracker.sql has been run.</p>}
      <div className="flex gap-2">
        <button disabled={!canSave || busy} onClick={save}
          className="px-5 py-2.5 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">
          {busy ? 'Saving…' : 'Save settings'}
        </button>
        <button onClick={() => { setF(toForm(DEFAULT_TAX_SETTINGS)); setMsg('Defaults filled in — press Save to keep them.'); }}
          className="px-5 py-2.5 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">
          Reset to Dec 2026 defaults
        </button>
      </div>
    </div>
  );
};

export default TaxSettingsPanel;
