'use client';
import { useEffect } from 'react';
import ProxyLiveshotFrame from './ProxyLiveshotFrame';
import { useCopySession, type CaptureMetadata } from './useCopySession';

type Props = { captureId: string; initialMetadata?: CaptureMetadata; autoWake?: boolean };

/** Full-bleed capture for third-party pages: fills its iframe exactly, contain-fits the app, one corner badge. */
export default function EmbedFrame({ captureId, initialMetadata, autoWake }: Props) {
  const copy = useCopySession(captureId, initialMetadata);
  const { metadata, state, sessionId, transport, error } = copy;
  const W = metadata?.width || 1024, H = metadata?.height || 768;

  // The extension click (or ?wake=1) already was the viewer's intent: wake visibly, no second click.
  // Runs once per mount (twice under dev StrictMode); wake() itself is idempotent while a copy is waking or live.
  const { wake } = copy;
  useEffect(() => { if (autoWake) void wake(); }, [autoWake, wake]);

  const label = state === 'LIVE' ? 'LIVE' : state === 'WAKING' ? 'WAKING' : 'SCREENSHOT';
  const dot = state === 'LIVE' ? 'bg-lime-300 animate-pulse' : state === 'WAKING' ? 'bg-amber-300 animate-pulse' : 'bg-stone-400';
  return <div className="fixed inset-0 overflow-hidden">
    <style>{'html,body{background:transparent!important;overflow:hidden}'}</style>
    <ProxyLiveshotFrame stillUrl={`/api/captures/${captureId}/still`} width={W} height={H} sessionId={sessionId} transport={transport} state={state} engaged={copy.engaged} firstClick={copy.firstClick}
      onWake={(point, options) => void copy.wake(point, options)} onReady={copy.onViewerReady} onError={copy.onViewerError} onInputComplete={copy.onInputComplete} />
    <div className="pointer-events-none absolute bottom-2 right-2 z-20 flex items-center gap-2 rounded-full border border-white/10 bg-black/70 py-1 pl-2.5 pr-1 font-mono text-[10px] tracking-[.14em] text-stone-200 shadow-lg backdrop-blur">
      <span role="status" className="flex items-center gap-1.5"><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dot}`} />LIVESHOT · {label}</span>
      <a href={`/s/${captureId}`} target="_blank" rel="noopener" className="pointer-events-auto rounded-full bg-white/10 px-2 py-0.5 tracking-normal text-stone-100 transition hover:bg-lime-200 hover:text-black">Open full Bug Room ↗</a>
    </div>
    {error && <p role="alert" className="absolute left-2 right-2 top-2 z-20 rounded border border-red-300/20 bg-black/80 p-2 text-xs text-red-200">{error}</p>}
  </div>;
}
