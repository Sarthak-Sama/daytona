'use client';
import { useEffect, useMemo, useState } from 'react';
import { bugStep, describeStep, stepSignals, type NetworkEntry, type Recording } from '@/lib/steps';

interface XrayDiff { path: string; before: unknown; after: unknown }

/** `/api/checkout?x=1` from a full or relative URL. */
const pathOf = (url: string) => { try { return new URL(url, 'http://x').pathname; } catch { return url; } };
/** A short error code from a JSON body, e.g. PAY-500. */
function errorCode(entry: NetworkEntry): string | undefined {
  if (!entry.responseBody) return undefined;
  try {
    const body = JSON.parse(entry.responseBody) as Record<string, unknown>;
    const nested = body.error && typeof body.error === 'object' ? body.error as Record<string, unknown> : undefined;
    const code = body.code ?? body.errorCode ?? nested?.code ?? (typeof body.error === 'string' && body.error.length <= 24 ? body.error : undefined);
    return typeof code === 'string' || typeof code === 'number' ? String(code) : undefined;
  } catch { return undefined; }
}
export function callout(entry: NetworkEntry) {
  const code = errorCode(entry);
  return `${entry.method} ${pathOf(entry.url)} → ${entry.status ?? entry.failure ?? 'failed'}${code ? ` ${code}` : ''}`;
}
function brief(value: unknown): string {
  if (value === null || value === undefined) return '∅';
  if (Array.isArray(value)) return `[${value.length}]`;
  if (typeof value === 'object') return `{${Object.keys(value).length}}`;
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > 18 ? `${s.slice(0, 16)}…` : s;
}

type Props = {
  recording?: Recording; width: number; height: number;
  sessionId?: string; live: boolean;
  /** The viewer has moved on in their live copy: the captured pins no longer describe what is on screen. */
  stale?: boolean;
  /** Lift the bottom strip (e.g. above the replay scrubber). */
  bottomOffset?: number;
  onPin: (entry: NetworkEntry | undefined, step: number) => void;
};

/**
 * A see-through layer over the stage. Red pins sit exactly where the tester acted when something failed.
 * Once the viewer has moved on in their live copy the pins fade away (a chip brings them back), and a compact
 * strip along the bottom edge shows which saved values changed since the capture, clear of the app's controls.
 */
export default function XrayOverlay({ recording, width, height, sessionId, live, stale = false, bottomOffset = 0, onPin }: Props) {
  const [revealed, setRevealed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (!stale) setRevealed(false); }, [stale]);
  const pinsHidden = stale && !revealed;
  const pins = useMemo(() => {
    if (!recording) return [];
    const signals = stepSignals(recording); const first = bugStep(recording);
    return recording.steps.flatMap(step => {
      const signal = signals.get(step.n);
      if (!signal || step.x === undefined || step.y === undefined) return [];
      const failure = signal.failures[0];
      return [{ step, failure, primary: step.n === first, text: failure ? callout(failure) : `${signal.errors} console error${signal.errors === 1 ? '' : 's'}` }];
    });
  }, [recording]);

  const [diffs, setDiffs] = useState<XrayDiff[]>([]);
  useEffect(() => {
    if (!live || !sessionId) { setDiffs([]); return; }
    let stopped = false; let busy = false;
    const load = async () => {
      if (busy) return; busy = true;
      try { const response = await fetch(`/api/sessions/${sessionId}/xray`, { cache: 'no-store' }); if (response.ok) { const data = await response.json() as { stateDiff?: XrayDiff[] }; if (!stopped) setDiffs(data.stateDiff ?? []); } }
      catch { /* keep the last chips */ } finally { busy = false; }
    };
    void load(); const timer = setInterval(load, 1500);
    return () => { stopped = true; clearInterval(timer); };
  }, [live, sessionId]);

  return <div className="pointer-events-none absolute inset-0 z-30 [animation:liveshot-fade_.18s_ease-out]" aria-label="X-Ray">
    <div className={`absolute inset-0 transition-opacity duration-500 ${stale ? 'opacity-40' : 'opacity-100'} bg-[#06100a]/45 [background-image:linear-gradient(rgba(190,242,100,.06)_1px,transparent_1px),linear-gradient(90deg,rgba(190,242,100,.06)_1px,transparent_1px)] [background-size:32px_32px]`} />
    <div className={`absolute inset-0 transition-opacity duration-500 ease-out ${pinsHidden ? 'opacity-0' : 'opacity-100'}`} aria-hidden={pinsHidden} inert={pinsHidden}>
    {pins.map(({ step, failure, primary, text }) => {
      const left = step.x! / width * 100, top = step.y! / height * 100; const flip = left > 62;
      return <button key={step.n} type="button" onClick={() => onPin(failure, step.n)} aria-label={`Step ${step.n}: ${describeStep(step)}. ${text}. Open in DevTools.`}
        className="group pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 outline-none" style={{ left: `${left}%`, top: `${top}%` }}>
        <span className={`relative block rounded-full bg-red-500 ring-2 ring-white/90 ${primary ? 'h-4 w-4 shadow-[0_0_0_6px_rgba(239,68,68,.25),0_0_28px_6px_rgba(239,68,68,.65)]' : 'h-3 w-3 opacity-80'}`}>
          {primary && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/70" />}
        </span>
        <span className={`absolute top-1/2 flex -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-md border border-red-400/40 bg-[#1a0b0b]/90 px-2.5 py-1.5 font-mono text-[11px] text-red-100 shadow-xl backdrop-blur-md transition group-hover:border-red-300 group-focus-visible:ring-2 group-focus-visible:ring-lime-200 ${flip ? 'right-6' : 'left-6'} ${primary ? '' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`}>
          <span className="text-red-300/70">#{step.n}</span>{text}<span className="text-red-300/60" aria-hidden>↗</span>
        </span>
      </button>;
    })}
    {!pins.length && !stale && <p className="absolute left-1/2 top-4 -translate-x-1/2 rounded-full border border-white/10 bg-black/60 px-3 py-1 text-xs text-stone-300 backdrop-blur-md">No failures were recorded at a point on screen.</p>}
    </div>
    {(live || (stale && pins.length > 0)) && <div className="absolute inset-x-3 flex items-center gap-1.5 transition-[bottom] duration-300" style={{ bottom: 12 + bottomOffset }} aria-live="polite">
      {stale && pins.length > 0 && <button type="button" onClick={() => setRevealed(v => !v)} aria-pressed={revealed} title={revealed ? 'Hide the pins from the captured moment' : 'Show where the captured error happened'}
        className="pointer-events-auto flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-red-400/30 bg-[#1a0b0b]/85 px-2.5 font-mono text-[10px] text-red-100 shadow-lg backdrop-blur-md transition hover:border-red-300/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime-200">
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" />captured error<span className="text-red-300/70">· {revealed ? 'hide' : 'show'}</span>
      </button>}
      {live && <>
        <button type="button" onClick={() => setExpanded(v => !v)} disabled={!diffs.length} aria-expanded={diffs.length ? expanded : undefined}
          className="pointer-events-auto flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-lime-300/20 bg-black/65 px-2.5 font-mono text-[10px] text-lime-200/85 shadow-lg backdrop-blur-md transition enabled:hover:border-lime-300/45 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime-200">
          <span className={`h-1.5 w-1.5 rounded-full ${diffs.length ? 'bg-lime-300' : 'bg-stone-500'}`} />
          {diffs.length ? `${diffs.length} saved value${diffs.length === 1 ? '' : 's'} changed` : 'Server state unchanged'}
          {diffs.length > 0 && <span className="text-stone-500" aria-hidden>{expanded ? '‹' : '›'}</span>}
        </button>
        {expanded && diffs.length > 0 && <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [animation:liveshot-fade_.18s_ease-out]">
          {diffs.map(d => <span key={d.path} title={`${d.path}: ${JSON.stringify(d.before)} → ${JSON.stringify(d.after)}`} className="flex h-7 max-w-[16rem] shrink-0 items-center truncate whitespace-nowrap rounded-full border border-lime-300/20 bg-[#0d150b]/85 px-2.5 font-mono text-[10px] text-stone-300 shadow-lg backdrop-blur-md">
            <span className="truncate text-stone-100">{d.path}</span>&nbsp;<span className="text-stone-500">{brief(d.before)}</span><span className="text-stone-500">&nbsp;→&nbsp;</span><span className="text-lime-200">{brief(d.after)}</span>
          </span>)}
        </div>}
      </>}
    </div>}
  </div>;
}
