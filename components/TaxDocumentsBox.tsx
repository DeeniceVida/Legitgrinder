import React, { useRef, useState } from 'react';
import { FileText, Paperclip, Trash2 } from 'lucide-react';
import { DOCUMENT_KINDS, DOCUMENT_LABEL, DocumentKind, TaxDocument } from '../utils/taxHealth';
import type { TaxStore } from './TaxTab';

/**
 * The paperwork on one order or one expense. Files go to a private bucket and
 * open through a link that lasts a minute. Paper kept elsewhere can be noted
 * instead ("paper file, drawer 2") — it still counts as held.
 */
const TaxDocumentsBox: React.FC<{
  owner: { orderKey: string } | { expenseId: string };
  docs: TaxDocument[];
  /** What this order still needs, to suggest the right kind first. */
  missing?: string[];
  defaultKind?: DocumentKind;
  canSave: boolean;
  store: TaxStore;
  onAdded: (d: TaxDocument) => void;
  onDeleted: (id: string) => void;
}> = ({ owner, docs, missing = [], defaultKind, canSave, store, onAdded, onDeleted }) => {
  const [kind, setKind] = useState<DocumentKind>(defaultKind || 'supplier_receipt');
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const add = async () => {
    setErr('');
    if (!file && !note.trim()) return setErr('Choose a file, or write where the paper is kept.');
    setBusy(true);
    try {
      const d = await store.addDoc({ ...('orderKey' in owner ? { orderKey: owner.orderKey } : { expenseId: owner.expenseId }), kind, file, note });
      onAdded(d);
      setFile(null); setNote('');
      if (fileRef.current) fileRef.current.value = '';
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const open = async (d: TaxDocument) => {
    // Open the tab first, while the click still counts, then point it at the link.
    const w = window.open('', '_blank');
    try { const url = await store.openDoc(d); if (w) w.location.href = url; else window.location.href = url; }
    catch (e: any) { w?.close(); setErr(e.message || String(e)); }
  };

  const field = 'px-3 py-2 rounded-xl bg-white border border-neutral-200 text-[12px] font-bold text-gray-800';

  return (
    <div className="mt-4 rounded-2xl bg-white border border-neutral-200 p-4">
      <div className="flex items-center gap-2">
        <Paperclip className="w-4 h-4 text-[#3D8593]" />
        <p className="text-[10px] font-black uppercase tracking-wider text-gray-500">Paperwork</p>
        {missing.length > 0
          ? <span className="text-[11px] font-bold text-[#c77700]">still needs: {missing.join(', ')}</span>
          : 'orderKey' in owner && <span className="text-[11px] font-bold text-emerald-600">complete</span>}
      </div>

      {docs.length > 0 && (
        <ul className="mt-3 divide-y divide-neutral-100">
          {docs.map(d => (
            <li key={d.id} className="py-2 flex items-center gap-3">
              <FileText className="w-4 h-4 text-gray-300 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-bold text-gray-800">{DOCUMENT_LABEL[d.kind]}</p>
                <p className="text-[10px] text-gray-400 truncate">
                  {d.fileName || 'No file'}{d.note ? ` · ${d.note}` : ''} · {new Date(d.uploadedAt).toLocaleDateString('en-GB')}
                </p>
              </div>
              {d.filePath && (
                <button onClick={() => open(d)} className="text-[11px] font-black text-[#3D8593] px-2 py-1 rounded-lg hover:bg-teal-50">Open</button>
              )}
              <button disabled={!canSave}
                onClick={() => { if (window.confirm(`Delete this ${DOCUMENT_LABEL[d.kind].toLowerCase()}? The file is removed for good.`)) store.deleteDoc(d).then(() => onDeleted(d.id)).catch(e => setErr(e.message)); }}
                className="p-1.5 rounded-lg hover:bg-red-50 disabled:opacity-30"><Trash2 className="w-3.5 h-3.5 text-red-400" /></button>
            </li>
          ))}
        </ul>
      )}

      {canSave ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select className={field} value={kind} onChange={e => setKind(e.target.value as DocumentKind)}>
            {DOCUMENT_KINDS.map(k => <option key={k} value={k}>{DOCUMENT_LABEL[k]}</option>)}
          </select>
          <input ref={fileRef} type="file" accept="application/pdf,image/*"
            onChange={e => setFile(e.target.files?.[0] || null)}
            className="text-[11px] text-gray-600 file:mr-2 file:px-3 file:py-2 file:rounded-xl file:border-0 file:bg-neutral-100 file:text-[11px] file:font-black" />
          <input className={`${field} flex-1 min-w-[180px]`} placeholder="or: where the paper is kept"
            value={note} onChange={e => setNote(e.target.value)} />
          <button disabled={busy} onClick={add}
            className="px-4 py-2 rounded-xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-wider disabled:opacity-40">
            {busy ? 'Adding…' : 'Add'}
          </button>
        </div>
      ) : (
        <p className="text-[11px] font-bold text-[#c77700] mt-2">Attaching documents switches on once add_tax_documents.sql has been run.</p>
      )}
      {err && <p className="text-[12px] font-bold text-red-600 mt-2">{err}</p>}
      <p className="text-[10px] text-gray-400 mt-2">PDF or photo, up to 10MB. Stored privately — only you can open them.</p>
    </div>
  );
};

export default TaxDocumentsBox;
