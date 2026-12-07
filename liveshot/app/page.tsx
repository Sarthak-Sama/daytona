'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import LiveshotViewer, { NavBar, type ViewerControls } from '@/components/LiveshotViewer';
import SnapToast, { ShutterIcon, type Snap } from '@/components/SnapToast';
import TesterMenu, { type RecentSnap } from '@/components/TesterMenu';
import { absoluteUrl, api, captureLiveshot, copyText } from '@/components/client-api';

type Golden = { sessionId: string; locked: boolean; mode: string };
const RECENT_KEY = 'liveshot.recent';
const noop = () => () => {};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export default function TesterConsole() {
  const [golden, setGolden] = useState<Golden>();
  const [error, setError] = useState('');
  const [size, setSize] = useState({ width: 1024, height: 768 });
  const [status, setStatus] = useState<{ busy: boolean; latency?: number }>({ busy: false });
  const [live, setLive] = useState(false);
  const [snap, setSnap] = useState<Snap | null>(null);
  const [snapping, setSnapping] = useState(false);
  const [recent, setRecent] = useState<RecentSnap[]>([]);
  const controls = useRef<ViewerControls | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const mac = useSyncExternalStore(noop, isMac, () => true);
  const shortcut = mac ? '⌘⇧L' : 'Ctrl+Shift+L';

  const loadGolden = useCallback(() => api<Golden>('/api/golden').then(data => { setGolden(data); setError(''); }).catch(err => setError((err as Error).message)), []);
  useEffect(() => { void loadGolden(); const timer = setInterval(loadGolden, 5000); return () => clearInterval(timer); }, [loadGolden]);

  useEffect(() => { try { setRecent(JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')); } catch { /* ignore a corrupt list */ } }, []);
  const remember = useCallback((update: (list: RecentSnap[]) => RecentSnap[]) => setRecent(list => {
    const next = update(list).slice(0, 12);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
    return next;
  }), []);

  // Fit the app's own viewport into the space between the bars (contain, never stretched), in pure CSS so it
  // follows the window fluidly: the cell is a size container and the stage takes the largest box of the app's ratio.
  const stage = { width: `min(100cqw, calc(100cqh * ${size.width} / ${size.height}))`, aspectRatio: `${size.width} / ${size.height}` };

  const ready = !!golden && !golden.locked;
  const flash = () => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    flashRef.current?.animate([{ opacity: calm ? 0.35 : 0.92 }, { opacity: 0 }], { duration: 180, easing: 'cubic-bezier(.2,0,.4,1)' });
    if (!calm) stageRef.current?.animate([{ transform: 'scale(.994)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
  };
  const shoot = useRef<() => void>(() => {});
  shoot.current = () => {
    if (!ready || snapping) return;
    flash(); setSnapping(true); setError(''); setSnap(null);
    const request = captureLiveshot();
    // Started inside the gesture so the clipboard write keeps its permission while the capture runs.
    const copied = copyText(request.then(capture => absoluteUrl(capture.url)));
    request.then(capture => {
      const link = absoluteUrl(capture.url);
      setSnap({ ...capture, link, still: `/api/captures/${capture.id}/still`, copied: null });
      remember(list => [{ id: capture.id, url: capture.url, ts: Date.now() }, ...list.filter(item => item.id !== capture.id)]);
      void copied.then(ok => setSnap(current => current?.id === capture.id ? { ...current, copied: ok } : current));
    }).catch(err => setError((err as Error).message)).finally(() => { setSnapping(false); void loadGolden(); });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'l') {
        // Capture phase: the shortcut must never reach the remote app.
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) shoot.current();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const dismiss = useCallback(() => setSnap(null), []);
  const noted = useCallback((id: string, note: string) => remember(list => list.map(item => item.id === id ? { ...item, note } : item)), [remember]);

  const pill = !golden ? 'Connecting…' : golden.locked ? 'Captured' : snapping ? 'Snapping…' : 'Snap Liveshot';

  return <main className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[56px_minmax(0,1fr)_68px] overflow-hidden bg-[#0e1010]">
    <header className="relative z-30 flex min-w-0 items-center gap-2 px-3 sm:px-5">
      <TesterMenu mode={golden?.mode} sessionId={golden?.sessionId} locked={golden?.locked} recent={recent} />
      <NavBar disabled={!ready} onNav={action => controls.current?.nav(action)} className="bg-[#161818]/80" />
      <p className="ml-auto flex items-center gap-2 text-xs text-stone-400" aria-live="polite">
        <span className={`h-1.5 w-1.5 rounded-full ${!golden ? 'animate-pulse bg-stone-400' : golden.locked ? 'bg-stone-500' : live ? 'bg-lime-300' : 'bg-amber-300'}`} />
        {!golden ? 'Connecting' : golden.locked ? 'Frozen' : live ? 'Live' : 'Polling'}
        {ready && status.latency !== undefined && <span className="tabular-nums text-stone-500">{status.latency} ms</span>}
      </p>
    </header>

    <div className="relative flex min-h-0 min-w-0 px-3 sm:px-5">
      <div className="grid min-h-0 min-w-0 flex-1 place-items-center" style={{ containerType: 'size' }}>
      <div ref={stageRef} style={stage} className={`relative max-w-full overflow-hidden rounded-[10px] bg-[#080909] ring-1 transition-shadow duration-500 ${ready ? 'shadow-[0_30px_80px_-30px_rgba(0,0,0,.9)] ring-white/10' : 'ring-white/5'}`}>
        <LiveshotViewer bare mode="tester" sessionId={golden?.sessionId} interactive={ready} waking={!golden} controls={controls} onStatus={setStatus} onLive={setLive} onSize={setSize} onError={setError} />
        <div className={`pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-lime-300 transition-opacity ${status.busy || snapping ? 'opacity-80' : 'opacity-0'}`} />
        <div ref={flashRef} aria-hidden="true" className="pointer-events-none absolute inset-0 bg-white opacity-0" />
        {golden?.locked && <p className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full border border-white/15 bg-black/70 px-3.5 py-1.5 text-xs text-stone-200 backdrop-blur">Frozen after capture. Continue from the share link.</p>}
      </div>
      </div>
    </div>

    <footer className="flex min-w-0 items-center gap-3 px-3 pr-56 sm:px-5 sm:pr-60">
      {error
        ? <p role="alert" className="truncate text-xs text-red-300">{error}</p>
        : <p className="hidden truncate text-xs text-stone-600 sm:block">Click and type in the app. Snap when the bug shows up.</p>}
    </footer>

    <div className="pointer-events-none fixed bottom-4 right-4 z-40 flex flex-col items-end gap-3 sm:bottom-5 sm:right-5">
      {snap && <SnapToast key={snap.id} snap={snap} onDismiss={dismiss} onNoteSaved={noted} />}
      <button type="button" onClick={() => shoot.current()} disabled={!ready || snapping} aria-keyshortcuts={mac ? 'Meta+Shift+L' : 'Control+Shift+L'} title={`Snap a Liveshot (${shortcut})`}
        className="pointer-events-auto group flex h-12 items-center gap-2.5 rounded-full bg-lime-200 py-1.5 pl-2 pr-2 text-sm font-semibold text-[#151710] shadow-[0_12px_32px_-8px_rgba(190,242,100,.35)] transition hover:bg-lime-100 active:scale-[.97] disabled:bg-[#2a2d2b] disabled:text-stone-400 disabled:shadow-none">
        <span className={`flex h-9 w-9 items-center justify-center rounded-full bg-[#151710] text-lime-200 transition group-disabled:bg-black/30 group-disabled:text-stone-500 ${snapping ? 'animate-spin' : ''}`}><ShutterIcon /></span>
        <span>{pill}</span>
        <kbd className="rounded-full bg-[#151710]/10 px-2.5 py-1 font-sans text-xs font-medium text-[#151710]/70 group-disabled:bg-white/5 group-disabled:text-stone-500">{shortcut}</kbd>
      </button>
    </div>
  </main>;
}
