'use client';
import { useEffect, useRef, useState } from 'react';
import RecordingStrip from './RecordingStrip';
import { ModeTag } from './StateBadge';
import { absoluteUrl, copyText } from './client-api';

export type RecentSnap = { id: string; url: string; ts: number; note?: string };

/** Everything the console used to show around the app, folded behind the wordmark. */
export default function TesterMenu({ mode, sessionId, locked, recent }: { mode?: string; sessionId?: string; locked?: boolean; recent: RecentSnap[] }) {
  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return <div ref={root} className="relative" onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
    <button type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(v => !v)}
      className={`flex h-9 items-center gap-2.5 rounded-md border px-2.5 text-sm font-semibold tracking-[.16em] transition ${open ? 'border-white/25 bg-white/10 text-white' : 'border-white/10 bg-[#161818]/80 text-stone-200 hover:border-white/20'}`}>
      <span className="flex h-5 w-5 items-center justify-center border border-lime-200/70 text-[10px] tracking-normal text-lime-200">L</span>
      <span className="hidden sm:inline">LIVESHOT</span>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className={`text-stone-500 transition-transform ${open ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
    </button>
    {open && <div role="dialog" aria-label="Console" className="absolute left-0 top-11 z-40 w-[min(380px,calc(100vw-2rem))] rounded-xl border border-white/12 bg-[#171919]/97 p-4 shadow-[0_24px_60px_-12px_rgba(0,0,0,.75)] backdrop-blur-md">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-stone-100">Tester console</p>
          <p className="mt-1 text-xs leading-5 text-stone-400">Reproduce the bug in the app, then snap. Whoever opens the link gets their own live copy of this exact moment.</p>
        </div>
        <ModeTag mode={mode} />
      </div>
      {locked && <p className="mt-3 rounded-md border border-white/12 bg-white/5 px-3 py-2 text-xs leading-5 text-stone-300">This app is frozen after its capture. Continue from the share link.</p>}
      <RecordingStrip sessionId={sessionId} disabled={locked} />
      <div className="mt-4 border-t border-white/8 pt-3">
        <p className="mb-2 text-xs text-stone-400">Recent snaps</p>
        {recent.length === 0
          ? <p className="text-xs text-stone-600">Nothing yet. Press the shutter to take your first.</p>
          : <ul className="-mx-1 max-h-64 space-y-0.5 overflow-y-auto">{recent.map(item => <li key={item.id} className="group flex items-center gap-2.5 rounded-md px-1 py-1 hover:bg-white/5">
            <img src={`/api/captures/${item.id}/still`} alt="" loading="lazy" className="h-9 w-12 shrink-0 rounded border border-white/10 object-cover" />
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1">
              <span className="block truncate text-xs text-stone-200">{item.note || 'Untitled snap'}</span>
              <span className="block text-[11px] text-stone-500">{new Date(item.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
            </a>
            <button type="button" onClick={async () => { if (await copyText(absoluteUrl(item.url))) { setCopiedId(item.id); setTimeout(() => setCopiedId(id => id === item.id ? '' : id), 1500); } }}
              className="shrink-0 rounded px-2 py-1 text-[11px] text-stone-500 opacity-0 transition group-hover:opacity-100 hover:text-stone-200 focus-visible:opacity-100">{copiedId === item.id ? 'Copied' : 'Copy'}</button>
          </li>)}</ul>}
      </div>
    </div>}
  </div>;
}
