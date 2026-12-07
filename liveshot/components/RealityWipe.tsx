'use client';
import { useEffect, useRef, useState } from 'react';
import type { FixVerification } from '@/lib/types';
import { ScaledProxyFrame, useFit, useShim } from './ProxyLiveshotFrame';

export type Reality = 'buggy' | 'fixed' | 'wipe';

/**
 * The AI-fixed copy, shown over the stage. "fixed" swaps the whole stage to the patched app;
 * "wipe" keeps the captured buggy still on the left and the live fixed app on the right, split by a handle.
 */
export default function RealityWipe({ mode, stillUrl, width, height, fixedSessionId }: { mode: Exclude<Reality, 'buggy'>; stillUrl: string; width: number; height: number; fixedSessionId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const fit = useFit(box, width, height);
  const [ready, setReady] = useState(false);
  const [split, setSplit] = useState(50);
  const [dragging, setDragging] = useState(false);
  useShim(frame, message => { if (message.type === 'ready') setReady(true); });
  // Some fixed copies may not carry a shim; show them once the document has loaded.
  useEffect(() => { const el = frame.current; if (!el) return; const done = () => setTimeout(() => setReady(true), 400); el.addEventListener('load', done); return () => el.removeEventListener('load', done); }, [fixedSessionId]);

  function moveTo(clientX: number) {
    const rect = box.current?.getBoundingClientRect(); if (!rect) return;
    const x = (clientX - rect.left - fit.left) / fit.width * 100;
    setSplit(Math.max(2, Math.min(98, x)));
  }
  const wipe = mode === 'wipe';

  return <div ref={box} className="absolute inset-0 z-20 overflow-hidden bg-[#080909]" aria-label={wipe ? 'Buggy capture compared with the AI-fixed live app' : 'AI-fixed live app'}>
    {wipe && <img src={stillUrl} alt="The captured buggy screen" draggable={false} className="absolute inset-0 h-full w-full select-none object-contain" />}
    <div className="absolute inset-0" style={wipe ? { clipPath: `inset(0 ${fit.left}px 0 ${fit.left + fit.width * split / 100}px)` } : undefined}>
      <ScaledProxyFrame sessionId={fixedSessionId} width={width} height={height} frameRef={frame} visible={ready} interactive={ready && !dragging} title="The AI-fixed copy of the app, live" />
      {!ready && <div className="absolute inset-0 grid place-items-center"><span className="rounded-full border border-lime-200/30 bg-black/70 px-4 py-2 font-mono text-xs text-lime-100">Opening the fixed copy…</span></div>}
    </div>
    {wipe && <>
      <span className="pointer-events-none absolute top-3 rounded-full bg-black/70 px-2.5 py-1 font-mono text-[10px] text-red-200 backdrop-blur" style={{ left: fit.left + 12 }}>Buggy · captured</span>
      <span className="pointer-events-none absolute top-3 rounded-full bg-black/70 px-2.5 py-1 font-mono text-[10px] text-lime-200 backdrop-blur" style={{ right: fit.left + 12 }}>AI-fixed · live</span>
      <div role="slider" tabIndex={0} aria-label="Wipe position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); moveTo(event.clientX); }}
        onPointerMove={event => { if (dragging) moveTo(event.clientX); }}
        onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)}
        onKeyDown={event => { if (event.key === 'ArrowLeft') setSplit(s => Math.max(2, s - 4)); if (event.key === 'ArrowRight') setSplit(s => Math.min(98, s + 4)); }}
        className="group absolute top-0 z-10 flex h-full w-8 -translate-x-1/2 cursor-ew-resize touch-none justify-center outline-none"
        style={{ left: fit.left + fit.width * split / 100 }}>
        <span className="h-full w-px bg-white/90 shadow-[0_0_12px_rgba(0,0,0,.8)]" />
        <span className="absolute top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/80 bg-black/70 text-xs text-white shadow-xl backdrop-blur group-focus-visible:ring-2 group-focus-visible:ring-lime-200" aria-hidden>⟷</span>
      </div>
    </>}
  </div>;
}

/** Patch & Prove: what the Detective changed and how it proved the fix, with a copyable unified diff. */
export function FixVerificationCard({ fix, onCopy }: { fix: FixVerification; onCopy: (text: string, done: string) => void | boolean | Promise<void | boolean> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(t); }, [copied]);
  async function copyPatch() {
    if (!fix.diff) return;
    const result = await onCopy(fix.diff, 'Patch copied as .diff.');
    if (result !== false) setCopied(true);
  }
  const tone = fix.status === 'verified' ? 'border-lime-300/30 bg-lime-300/[.05]' : fix.status === 'failed' ? 'border-red-400/30 bg-red-500/[.05]' : 'border-white/10 bg-white/[.02]';
  const lines = fix.diff ? fix.diff.split('\n') : [];
  return <section aria-label="Fix verification" className={`rounded-xl border p-4 ${tone}`}>
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-medium text-stone-100">{fix.status === 'verified' ? '✓ Fix verified in a live copy' : fix.status === 'failed' ? 'The proposed fix did not hold' : 'Fix not attempted'}</h3>
      {fix.diff && <button onClick={() => void copyPatch()} aria-live="polite" className={`shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs transition ${copied ? 'border-lime-300/50 bg-lime-300/10 text-lime-200' : 'border-white/15 text-stone-200 hover:border-lime-200/50 hover:text-lime-100'}`}>{copied ? 'Copied ✓' : 'Copy patch (.diff)'}</button>}
    </div>
    {fix.checkSummary && <p className="mt-2 text-sm leading-relaxed text-stone-300">{fix.checkSummary}</p>}
    {lines.length > 0 && <details className="mt-3 overflow-hidden rounded-lg border border-white/10 bg-black/40" open={fix.status === 'verified' && lines.length < 40}>
      <summary className="px-3 py-2 text-xs text-stone-400 hover:text-stone-200">Patch · {lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length} added, {lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length} removed</summary>
      <pre className="max-h-80 overflow-auto border-t border-white/10 py-2 font-mono text-[11px] leading-5">{lines.map((line, i) => <span key={i} className={`block px-3 ${line.startsWith('+') && !line.startsWith('+++') ? 'bg-lime-300/[.08] text-lime-200' : line.startsWith('-') && !line.startsWith('---') ? 'bg-red-500/[.08] text-red-200' : line.startsWith('@@') ? 'text-sky-300/80' : 'text-stone-400'}`}>{line || ' '}</span>)}</pre>
    </details>}
  </section>;
}
