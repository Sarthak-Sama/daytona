'use client';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { copyText, saveCaptureNote, type CaptureLink } from './client-api';

export type Snap = CaptureLink & { link: string; still?: string; copied: boolean | null };

/** The floating receipt after a snap: the link is already on the clipboard, everything else is optional. */
export default function SnapToast({ snap, onDismiss, onNoteSaved }: { snap: Snap; onDismiss: () => void; onNoteSaved?: (id: string, note: string) => void }) {
  const [qr, setQr] = useState('');
  const [showQr, setShowQr] = useState(false);
  const [note, setNote] = useState('');
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [copied, setCopied] = useState<boolean | null>(snap.copied);
  const [engaged, setEngaged] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [prevCopied, setPrevCopied] = useState(snap.copied);
  if (snap.copied !== prevCopied) { setPrevCopied(snap.copied); setCopied(snap.copied); }

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    root.current?.animate([{ opacity: 0, transform: 'translateY(10px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, []);

  useEffect(() => {
    if (!showQr || qr) return;
    void QRCode.toDataURL(snap.link, { width: 360, margin: 1, color: { dark: '#111311', light: '#e4e5dc' } }).then(setQr).catch(() => undefined);
  }, [showQr, qr, snap.link]);

  // Like a screenshot thumbnail: it slips away on its own unless you reach for it.
  useEffect(() => {
    if (engaged || showQr || note) return;
    const timer = setTimeout(onDismiss, 9000);
    return () => clearTimeout(timer);
  }, [engaged, showQr, note, onDismiss]);

  async function save() {
    const text = note.trim(); if (!text) return;
    setNoteState('saving');
    try { await saveCaptureNote(snap.id, text); setNoteState('saved'); onNoteSaved?.(snap.id, text); }
    catch { setNoteState('error'); }
  }

  const failed = copied === false;
  return <div ref={root} role="status" aria-live="polite" onPointerEnter={() => setEngaged(true)} onFocusCapture={() => setEngaged(true)}
    className="pointer-events-auto w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-white/12 bg-[#181a1a]/95 shadow-[0_24px_60px_-12px_rgba(0,0,0,.7)] backdrop-blur-md">
    <div className="flex items-start gap-3 p-3">
      {snap.still
        ? <img src={snap.still} alt="" className="h-14 w-[74px] shrink-0 rounded-md border border-white/10 object-cover" />
        : <span aria-hidden="true" className="flex h-14 w-[74px] shrink-0 items-center justify-center rounded-md border border-lime-200/25 bg-lime-200/[.06] text-lime-200"><ShutterIcon /></span>}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-stone-100">{copied === null ? 'Liveshot taken' : failed ? 'Liveshot taken. Copy the link below.' : 'Liveshot taken. Link copied.'}</p>
        <a href={snap.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 block truncate font-mono text-[11px] text-stone-400 hover:text-stone-200" title={snap.link}>{snap.link.replace(/^https?:\/\//, '')}</a>
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-stone-500 transition hover:bg-white/10 hover:text-stone-200">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
    <div className="flex items-center gap-1.5 px-3 pb-3">
      <a href={snap.url} target="_blank" rel="noopener noreferrer" className="rounded-md bg-lime-200 px-3 py-1.5 text-xs font-semibold text-[#151710] transition hover:bg-lime-100">Open ↗</a>
      <button type="button" onClick={async () => setCopied(await copyText(snap.link))} className={`rounded-md border px-3 py-1.5 text-xs transition ${failed ? 'border-lime-200/50 text-lime-100' : 'border-white/12 text-stone-300 hover:border-white/30 hover:text-white'}`}>{copied ? 'Copied' : 'Copy link'}</button>
      <button type="button" aria-expanded={showQr} onClick={() => setShowQr(v => !v)} className={`rounded-md border px-3 py-1.5 text-xs transition ${showQr ? 'border-white/30 bg-white/10 text-white' : 'border-white/12 text-stone-300 hover:border-white/30 hover:text-white'}`}>QR code</button>
    </div>
    {failed && <input readOnly value={snap.link} onFocus={event => event.currentTarget.select()} aria-label="Share link" className="mx-3 mb-3 block w-[calc(100%-1.5rem)] rounded-md border border-white/12 bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-stone-200 outline-none focus:border-lime-200/50" />}
    {showQr && <div className="border-t border-white/8 px-3 py-3">
      {qr ? <img src={qr} alt="QR code for this Liveshot link" width={180} height={180} className="mx-auto rounded-md" /> : <div className="mx-auto h-[180px] w-[180px] animate-pulse rounded-md bg-white/5" />}
      <p className="mt-2 text-center text-[11px] leading-4 text-stone-500">Phones need to reach this host. Use your tunnel URL for this console.</p>
    </div>}
    <form className="flex items-center gap-2 border-t border-white/8 px-3 py-2.5" onSubmit={event => { event.preventDefault(); void save(); }}>
      <input value={note} onChange={event => { setNote(event.target.value); if (noteState !== 'saving') setNoteState('idle'); }} maxLength={2000} placeholder="Add a note for whoever opens it" aria-label="Note for this Liveshot"
        className="min-w-0 flex-1 bg-transparent py-1 text-sm text-stone-100 outline-none placeholder:text-stone-600" />
      {note.trim() && <button type="submit" disabled={noteState === 'saving' || noteState === 'saved'} className="shrink-0 rounded-md px-2 py-1 text-xs text-lime-200 transition hover:bg-lime-200/10 disabled:opacity-60">{noteState === 'saving' ? 'Saving…' : noteState === 'saved' ? 'Saved' : 'Save'}</button>}
    </form>
    {noteState === 'error' && <p role="alert" className="px-3 pb-2.5 text-xs text-red-300">The note was not saved. Try again.</p>}
  </div>;
}

export function ShutterIcon({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" /><path d="M14.3 3.3 8.6 13.2M20.7 9.5H9.3M17.7 18.9l-5.7-9.9M9.7 20.7l5.7-9.9M3.3 14.5h11.4M6.3 5.1l5.7 9.9" />
  </svg>;
}
