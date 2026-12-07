'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ViewerControls, NavAction } from './LiveshotViewer';
import { ModeTag } from './StateBadge';
import DevtoolsDock, { type DockTab } from './DevtoolsDock';
import InvestigationPanel from './InvestigationPanel';
import XrayPanel from './XrayPanel';
import XrayOverlay from './XrayOverlay';
import RealityWipe, { FixVerificationCard, type Reality } from './RealityWipe';
import ProxyLiveshotFrame, { type ShimMessage } from './ProxyLiveshotFrame';
import CopiesPanel from './CopiesPanel';
import PillDock, { DockMenu, DockSegmented, MenuItem, PillButton, PillDivider } from './PillDock';
import { useCopySession, type CaptureMetadata } from './useCopySession';
import { api, saveCaptureNote } from './client-api';
import { bugStep, describeStep, isFailure, markdownReport, playwrightTest, relativeTime, stepSignals, type NetworkEntry, type RecordedStep, type Recording, type StepSignal } from '@/lib/steps';

export type PublicRecording = Recording & { available: boolean; capturedAt?: number };
const CAPTURED = undefined;
const emptyRecording = (): PublicRecording => ({ available: true, startedAt: Date.now(), steps: [], console: [], network: [] });

type Props = { captureId: string; initialMetadata?: CaptureMetadata; initialRecording?: PublicRecording };

export default function BugRoom({ captureId, initialMetadata, initialRecording }: Props) {
  const copy = useCopySession(captureId, initialMetadata);
  const { metadata, state, sessionId, transport, diagnosis } = copy;
  const W = metadata?.width || 1024, H = metadata?.height || 768;
  const [recording, setRecording] = useState<PublicRecording | undefined>(initialRecording);
  const [live, setLive] = useState<PublicRecording>();
  const [shimLog, setShimLog] = useState<PublicRecording>();
  const [liveTick, setLiveTick] = useState(0);
  const [source, setSource] = useState<'tester' | 'live'>('tester');
  const [selected, setSelected] = useState<number | undefined>(CAPTURED);
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState<DockTab>('console');
  const [focusRequest, setFocusRequest] = useState<{ id: number; key: number }>();
  const [panel, setPanel] = useState<{ replay: boolean; xray: boolean; devtools: boolean; detective: boolean }>({ replay: false, xray: false, devtools: false, detective: false });
  const [xrayHeld, setXrayHeld] = useState(false);
  const [menu, setMenu] = useState<'export' | 'more' | null>(null);
  const [reality, setReality] = useState<Reality>('buggy');
  const [toast, setToast] = useState('');
  const [status, setStatus] = useState<{ busy: boolean; latency?: number }>({ busy: false });
  const [snapping, setSnapping] = useState(false);
  const [wakeMs, setWakeMs] = useState<number>();
  const engagedAt = useRef<number | undefined>(undefined);
  const switchedToLive = useRef(false);
  const controls = useRef<ViewerControls | null>(null);
  const stillUrl = `/api/captures/${captureId}/still`;
  const steps = useMemo(() => recording?.steps ?? [], [recording]);
  const signals = useMemo(() => recording ? stepSignals(recording) : new Map<number, StepSignal>(), [recording]);
  const firstBug = useMemo(() => recording ? bugStep(recording) : undefined, [recording]);
  const title = metadata?.note || 'Untitled bug';
  const fix = diagnosis?.fixVerification;
  const fixedSessionId = fix?.status === 'verified' ? fix.fixedSessionId : undefined;
  const xrayVisible = panel.xray || xrayHeld;
  const toggle = (key: keyof typeof panel, value?: boolean) => setPanel(p => ({ ...p, [key]: value ?? !p[key] }));

  // The tester's recording. Server-rendered when possible so the step count never flashes.
  useEffect(() => {
    let active = true;
    const preload = (r: PublicRecording) => { for (const s of r.steps) if (s.hasThumb) new Image().src = `/api/captures/${captureId}/steps/${s.n}`; if (r.initialThumb) new Image().src = `/api/captures/${captureId}/steps/0`; };
    if (initialRecording) preload(initialRecording);
    else api<PublicRecording>(`/api/captures/${captureId}/recording`).then(r => { if (!active) return; setRecording(r); preload(r); }).catch(() => undefined);
    return () => { active = false; };
  }, [captureId, initialRecording]);

  // Your copy records its own console and network from the moment it wakes.
  const loadLive = useRef<() => void>(() => {});
  useEffect(() => {
    setShimLog(undefined);
    if (state !== 'LIVE' || !sessionId) { setLive(undefined); loadLive.current = () => {}; return; }
    let stopped = false;
    const load = () => api<PublicRecording>(`/api/sessions/${sessionId}/recording`).then(r => { if (!stopped) setLive(r); }).catch(() => undefined);
    loadLive.current = load; void load(); const timer = setInterval(load, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [state, sessionId]);
  useEffect(() => { if (!liveTick) return; const t = setTimeout(() => loadLive.current(), 300); return () => clearTimeout(t); }, [liveTick, copy.inputCount]);
  useEffect(() => { if (copy.inputCount > 0 && !switchedToLive.current) { switchedToLive.current = true; setSource('live'); } }, [copy.inputCount]);
  useEffect(() => { if (state !== 'LIVE') { switchedToLive.current = false; setSource('tester'); } }, [state]);
  useEffect(() => { if (!fixedSessionId) setReality('buggy'); }, [fixedSessionId]);

  // Wake latency: from the click that committed to the moment the copy is live. Shown briefly, then fades.
  useEffect(() => { if (copy.engaged && state !== 'LIVE') engagedAt.current ??= performance.now(); if (!copy.engaged) engagedAt.current = undefined; }, [copy.engaged, state]);
  useEffect(() => {
    if (state !== 'LIVE' || engagedAt.current === undefined) return;
    setWakeMs(Math.round(performance.now() - engagedAt.current)); engagedAt.current = undefined;
    const t = setTimeout(() => setWakeMs(undefined), 3000); return () => clearTimeout(t);
  }, [state]);

  // The live iframe reports as it happens; keep a local log so DevTools moves before the next poll.
  const onShim = useCallback((message: ShimMessage) => {
    if (message.type === 'ready') return;
    setLiveTick(t => t + 1);
    setShimLog(prev => {
      const r = prev ? { ...prev } : emptyRecording(); const t = Date.now(); const id = t * 1000 + Math.floor(Math.random() * 1000);
      if (message.type === 'console') r.console = [...r.console, { id, t, level: message.level, text: message.text }];
      else if (message.type === 'network') r.network = [...r.network, { id, t, method: message.method, url: message.url, status: message.status, resourceType: 'fetch' }];
      else if (message.type === 'step') r.steps = [...r.steps, { n: (r.steps.at(-1)?.n ?? 0) + 1, t, url: '', action: 'click', x: message.x, y: message.y, target: message.target }];
      return r;
    });
  }, []);

  // Replay: walk the steps, then land on the captured moment.
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      setSelected(current => {
        const next = current === CAPTURED ? steps[0]?.n : steps[steps.findIndex(s => s.n === current) + 1]?.n;
        if (next === undefined) setPlaying(false);
        return next;
      });
    }, selected === CAPTURED ? 250 : 1500);
    return () => clearTimeout(timer);
  }, [playing, selected, steps]);

  const go = useCallback((delta: number) => {
    setPlaying(false);
    setSelected(current => {
      const index = current === CAPTURED ? steps.length : steps.findIndex(s => s.n === current);
      const next = Math.max(0, Math.min(steps.length, index + delta));
      return next === steps.length ? CAPTURED : steps[next].n;
    });
  }, [steps]);
  const closeReplay = useCallback(() => { setPlaying(false); setSelected(CAPTURED); toggle('replay', false); }, []);
  const playPause = useCallback(() => { setPlaying(p => { if (!p) setSelected(s => s !== CAPTURED && s === steps.at(-1)?.n ? CAPTURED : s); return !p; }); }, [steps]);

  useEffect(() => {
    const typing = (target: EventTarget | null) => !!(target as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable="true"]');
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || typing(event.target)) return;
      if (event.key === 'Escape') { setMenu(null); setPanel(p => ({ ...p, devtools: false, detective: false })); setXrayHeld(false); if (selected !== CAPTURED) { setPlaying(false); setSelected(CAPTURED); } return; }
      if ((event.key === 'x' || event.key === 'X') && !event.metaKey && !event.ctrlKey && !event.altKey) { setXrayHeld(true); return; }
      if (!panel.replay || !steps.length) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); go(1); }
      if (event.key === ' ') { event.preventDefault(); playPause(); }
    }
    function onUp(event: KeyboardEvent) { if (event.key === 'x' || event.key === 'X') setXrayHeld(false); }
    const onBlur = () => setXrayHeld(false);
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onUp); window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp); window.removeEventListener('blur', onBlur); };
  }, [go, playPause, panel.replay, steps.length, selected]);

  function selectStep(n: number | undefined) { setPlaying(false); setSelected(n === 0 ? steps[0]?.n : n); if (n !== CAPTURED) toggle('replay', true); }
  function flash(text: string) { setToast(text); setTimeout(() => setToast(t => t === text ? '' : t), 2600); }
  async function copyText(text: string, done: string) { let ok = true; try { await navigator.clipboard.writeText(text); flash(done); } catch { ok = false; flash('Copy failed. Your browser blocked the clipboard.'); } setMenu(null); return ok; }
  async function saveNote(note: string) {
    try { await saveCaptureNote(captureId, note); await copy.refreshMetadata(); flash('Note saved.'); }
    catch (err) { flash((err as Error).message); }
  }
  /** Fork From Any Step: leave the replay and go live in a fresh copy rewound to step `n`. */
  function branchFrom(n: number) { closeReplay(); setReality('buggy'); setXrayHeld(false); void copy.branch(n); }
  const link = typeof location !== 'undefined' ? `${location.origin}/s/${captureId}` : `/s/${captureId}`;
  const liveLog = live?.available ? live : shimLog;
  const shown = source === 'live' && liveLog ? liveLog : recording;
  const errors = recording?.console.filter(c => c.level === 'error').length ?? 0;
  const failures = recording?.network.filter(isFailure) ?? [];
  const running = !!diagnosis && (diagnosis.status === 'starting' || diagnosis.status === 'running');
  const viewingFixed = reality !== 'buggy' && !!fixedSessionId;
  const snapSession = reality === 'fixed' && fixedSessionId ? fixedSessionId : state === 'LIVE' ? sessionId : undefined;
  const branchStep = copy.branchStep;
  const lastStep = steps.at(-1)?.n;
  // The captured error pins describe the captured screen; once you have moved on in your copy they step aside.
  const pinsStale = selected === CAPTURED && state === 'LIVE' && (copy.inputCount > 0 || branchStep !== undefined);

  function openRequest(entry: NetworkEntry | undefined, step: number) {
    setSource('tester'); setSelected(CAPTURED); setPanel(p => ({ ...p, devtools: true }));
    if (entry) { setTab('network'); setFocusRequest({ id: entry.id, key: Date.now() }); } else { setTab('console'); }
    void step;
  }

  async function snap() {
    if (!snapSession || snapping) return;
    setSnapping(true);
    try {
      const result = await api<{ id: string; url: string }>(`/api/sessions/${snapSession}/capture`, { method: 'POST', body: JSON.stringify({ note: metadata?.note }) });
      await copyText(new URL(result.url, location.origin).href, 'Snapshot taken. Its link is on your clipboard.');
    } catch (err) { flash((err as Error).message); } finally { setSnapping(false); }
  }

  function download() {
    if (!recording) return;
    const blob = new Blob([playwrightTest(recording, { title: `LIVESHOT ${captureId}: ${title}` })], { type: 'text/plain' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `liveshot-${captureId}.spec.ts`; a.click(); URL.revokeObjectURL(a.href); setMenu(null);
  }

  const detectiveBadge = running ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-lime-300 shadow-[0_0_8px_#bef264]" /> : fix?.status === 'verified' ? <span className="rounded-full bg-lime-300/15 px-1.5 text-[10px] font-medium text-lime-200">✓ Fixed</span> : diagnosis?.status === 'done' ? <span className="text-[10px] text-lime-300">✓</span> : null;
  const stepsList = <StepsList steps={steps} recording={recording} signals={signals} firstBug={firstBug} selected={selected} state={state} onSelect={n => selectStep(n)} onBug={() => { if (firstBug === undefined) return; const failed = signals.get(firstBug)?.failures[0]; if (failed) openRequest(failed, firstBug); else { setTab('console'); selectStep(firstBug); } }} note={metadata?.note} />;

  return <div className="relative h-dvh overflow-clip bg-[#0a0b0b] text-stone-200">
    {/* Top bar */}
    <header className="absolute inset-x-0 top-0 z-40 flex h-11 items-center gap-3 border-b border-white/[.06] bg-[#0a0b0b]/70 px-3 backdrop-blur-xl sm:px-4">
      <a href="/" aria-label="LIVESHOT home" className="flex h-6 w-6 shrink-0 items-center justify-center border border-lime-200/70 text-[10px] font-semibold text-lime-200">L</a>
      <div className="flex min-w-0 flex-1 items-baseline gap-3">
        <NoteTitle note={metadata?.note} onSave={saveNote} />
        <p className="hidden shrink-0 font-mono text-[10px] text-stone-500 md:block" suppressHydrationWarning>
          {metadata ? new Date(metadata.createdAt).toLocaleString('en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''}
          {recording ? ` · ${steps.length} step${steps.length === 1 ? '' : 's'}` : ''}
          {errors ? <span className="text-red-300/90"> · {errors} error{errors > 1 ? 's' : ''}</span> : null}
          {failures.length ? <span className="text-red-300/90"> · {failures.length} failed</span> : null}
        </p>
      </div>
      {branchStep !== undefined && !viewingFixed && <BranchChip step={branchStep} onBack={() => { setReality('buggy'); void copy.newCopy(); }} />}
      {state === 'LIVE' && !viewingFixed && <Nav onNav={action => controls.current?.nav(action)} />}
      <LiveDot state={state} transport={transport} status={status} fixed={viewingFixed} wakeMs={wakeMs} />
      <span className="hidden sm:block"><ModeTag mode={metadata?.mode} /></span>
      <button onClick={() => void copyText(link, 'Link copied. Anyone who opens it gets their own copy.')} className="h-7 shrink-0 rounded-md border border-white/15 px-2.5 text-xs text-stone-200 transition hover:border-white/30 hover:bg-white/5">Copy link</button>
    </header>

    {/* Stage */}
    <main className="absolute inset-0 px-3 pb-[5.5rem] pt-14 sm:px-8 sm:pt-16 lg:px-14">
      <div className="grid h-full w-full place-items-center" style={{ containerType: 'size' }}>
        <div className="relative" style={{ width: `min(100cqw, calc(100cqh * ${W} / ${H}))`, aspectRatio: `${W} / ${H}` }}>
          <div className={`absolute inset-0 overflow-hidden rounded-xl bg-[#080909] shadow-[0_50px_140px_-40px_rgba(0,0,0,.95)] ring-1 transition-[box-shadow,--tw-ring-color] duration-700 ${viewingFixed ? 'ring-lime-300/60' : state === 'LIVE' ? 'ring-lime-300/40' : state === 'WAKING' ? 'ring-lime-200/25' : 'ring-white/10'}`}>
            <ProxyLiveshotFrame stillUrl={stillUrl} width={W} height={H} sessionId={sessionId} transport={transport} state={state} engaged={copy.engaged} firstClick={copy.firstClick}
              onWake={(point, options) => { if (!options?.silent) setSelected(CAPTURED); void copy.wake(point, options); }}
              onReady={copy.onViewerReady} onError={copy.onViewerError} onInputComplete={copy.onInputComplete} onStatus={setStatus} controls={controls} onShim={onShim} />
            {state === 'STILL' && !copy.engaged && selected === CAPTURED && !viewingFixed && !panel.replay && <TakeControlHint />}
            {branchStep !== undefined && <BranchVeil captureId={captureId} steps={steps} step={branchStep} initialThumb={!!recording?.initialThumb} visible={state !== 'LIVE'} />}
            {state === 'WAKING' && <WakingOverlay branchStep={branchStep} />}
            {viewingFixed && <RealityWipe key={fixedSessionId} mode={reality as 'fixed' | 'wipe'} stillUrl={stillUrl} width={W} height={H} fixedSessionId={fixedSessionId!} />}
            {selected !== CAPTURED && <Replay captureId={captureId} steps={steps} n={selected} initialThumb={!!recording?.initialThumb} onExit={() => selectStep(CAPTURED)} live={state === 'LIVE'} width={W} height={H} />}
            {xrayVisible && <XrayOverlay recording={recording} width={W} height={H} sessionId={sessionId} live={state === 'LIVE'} stale={pinsStale} bottomOffset={panel.replay && steps.length > 0 ? 64 : 0} onPin={openRequest} />}
            {panel.replay && steps.length > 0 && <Scrubber captureId={captureId} steps={steps} signals={signals} selected={selected} playing={playing} onPlay={playPause} onSelect={selectStep} onClose={closeReplay} onBranch={selected !== CAPTURED && lastStep !== undefined && selected < lastStep ? () => branchFrom(selected) : undefined} />}
          </div>
        </div>
      </div>
      {copy.error && <p role="alert" className="absolute inset-x-4 bottom-20 z-30 mx-auto w-fit max-w-xl rounded-full border border-red-300/20 bg-[#1c1111]/90 px-4 py-2 text-center text-sm text-red-200 backdrop-blur">{copy.error}{state === 'STILL' && <button onClick={() => void copy.wake()} className="ml-3 underline underline-offset-2">Retry</button>}</p>}
    </main>

    {/* DevTools drawer */}
    <div aria-hidden={!panel.devtools} inert={!panel.devtools} className={`absolute inset-x-0 bottom-0 z-40 flex h-[46vh] min-h-[260px] flex-col overflow-hidden rounded-t-2xl border-t border-white/10 bg-[#0c0d0d]/[.97] shadow-[0_-30px_80px_-20px_rgba(0,0,0,.8)] backdrop-blur-xl transition-transform duration-300 ease-[cubic-bezier(.2,.8,.2,1)] ${panel.devtools ? 'translate-y-0' : 'translate-y-full'}`}>
      <DevtoolsDock recording={shown} source={source === 'live' && liveLog ? 'live' : 'tester'} onSource={setSource} liveAvailable={!!liveLog} selectedStep={source === 'tester' ? selected : undefined} onSelectStep={n => { setSource('tester'); selectStep(n); }} tab={tab} onTab={setTab} expanded onToggle={() => toggle('devtools', false)} toggleStyle="close" focusRequest={focusRequest}
        steps={stepsList} stepsBadge={steps.length ? <span className="text-[10px] text-stone-500">{steps.length}</span> : null}
        server={state === 'LIVE' && sessionId ? <div className="max-w-3xl"><XrayPanel sessionId={sessionId} refreshKey={copy.inputCount} live /></div> : <CapturedServer logs={metadata?.logsTail} state={metadata?.debugState} />} />
    </div>

    {/* AI Detective drawer */}
    <aside aria-label="AI Detective" aria-hidden={!panel.detective} inert={!panel.detective} className={`absolute bottom-0 right-0 top-11 z-[55] flex w-[min(480px,100vw)] lg:z-40 flex-col border-l border-white/10 bg-[#0c0d0d]/[.97] shadow-[-30px_0_80px_-20px_rgba(0,0,0,.8)] backdrop-blur-xl transition-transform duration-300 ease-[cubic-bezier(.2,.8,.2,1)] ${panel.detective ? 'translate-x-0' : 'translate-x-full'}`}>
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[.06] px-4">
        <span className="flex items-center gap-2 text-xs text-stone-400">Diagnosis{detectiveBadge}</span>
        <button onClick={() => toggle('detective', false)} aria-label="Close AI Detective" className="flex h-7 w-7 items-center justify-center rounded text-stone-400 hover:bg-white/5 hover:text-stone-100">✕</button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {fix && <FixVerificationCard fix={fix} onCopy={(text, done) => void copyText(text, done)} />}
        {fix?.status === 'verified' && fixedSessionId && <div className="flex flex-wrap gap-2">
          <button onClick={() => { setReality('fixed'); toggle('detective', false); }} className="rounded-md bg-lime-200 px-3 py-1.5 text-xs font-semibold text-black hover:bg-lime-100">See the fixed app</button>
          <button onClick={() => { setReality('wipe'); toggle('detective', false); }} className="rounded-md border border-white/15 px-3 py-1.5 text-xs text-stone-200 hover:border-white/30">Compare with a wipe</button>
        </div>}
        <InvestigationPanel captureId={captureId} investigationId={copy.investigationId} onInvestigation={copy.setInvestigationId} />
      </div>
    </aside>

    {/* Floating pill dock */}
    <PillDock raised={panel.devtools} shifted={panel.detective}>
      <PillButton icon="replay" label="Replay" active={panel.replay} disabled={!steps.length} title={steps.length ? 'Replay the tester’s steps' : 'No steps were recorded'} onClick={() => { if (panel.replay) closeReplay(); else { toggle('replay', true); setSelected(steps[0]?.n); setPlaying(true); } }} />
      <PillButton icon="xray" label="X-Ray" active={xrayVisible} title="X-Ray (hold X)" onClick={() => toggle('xray')} />
      <PillButton icon="devtools" label="DevTools" active={panel.devtools} onClick={() => toggle('devtools')} badge={errors || failures.length ? <span className="h-1.5 w-1.5 rounded-full bg-red-400" /> : null} />
      <PillButton icon="detective" label="AI Detective" active={panel.detective} onClick={() => toggle('detective')} badge={detectiveBadge} />
      <PillDivider />
      <PillButton icon="snap" label={snapping ? 'Snapping…' : 'Snap'} disabled={!snapSession || snapping} title={snapSession ? 'Capture this moment as a new link' : 'Take control of the screenshot first'} onClick={() => void snap()} />
      <div className="relative">
        <PillButton icon="export" label="Export" caret active={menu === 'export'} onClick={() => setMenu(m => m === 'export' ? null : 'export')} />
        {menu === 'export' && <DockMenu onClose={() => setMenu(null)}>
          <MenuItem title="Copy as issue (Markdown)" hint="Steps, failed requests, console errors and this link" disabled={!recording?.available} onClick={() => recording && void copyText(markdownReport(recording, { title, link, capturedAt: recording.capturedAt }), 'Issue Markdown copied.')} />
          <MenuItem title="Copy Playwright test" hint="Replays the steps and fails where the bug appears" disabled={!recording?.available} onClick={() => recording && void copyText(playwrightTest(recording, { title: `LIVESHOT ${captureId}: ${title}` }), 'Playwright test copied.')} />
          <MenuItem title="Download .spec.ts" hint="Same test, as a file" disabled={!recording?.available} onClick={download} />
          <a role="menuitem" href={`/s/${captureId}/split`} className="block border-t border-white/10 px-4 py-2.5 text-xs text-stone-300 hover:bg-white/5 hover:text-stone-100">Compare side by side ↗</a>
        </DockMenu>}
      </div>
      <div className="relative">
        <PillButton icon="more" label="My copy" title="Reset, restart and see who else has a copy" caret active={menu === 'more'} onClick={() => setMenu(m => m === 'more' ? null : 'more')} />
        {menu === 'more' && <DockMenu onClose={() => setMenu(null)} wide>
          <MenuItem title="Reset my copy" hint="Discard what you did and return to the captured moment" disabled={!sessionId && state === 'STILL'} onClick={() => { setMenu(null); setReality('buggy'); void copy.reset(); }} />
          <MenuItem title="Start a fresh copy" hint="Throw this copy away and wake a new one right now" onClick={() => { setMenu(null); setReality('buggy'); void copy.newCopy(); }} />
          <div className="border-t border-white/10 px-4 py-3"><CopiesPanel captureId={captureId} sessions={metadata?.sessions || []} compact /></div>
        </DockMenu>}
      </div>
      {fixedSessionId && <>
        <PillDivider />
        <DockSegmented<Reality> label="Which version to show" value={reality} onChange={setReality} options={[{ value: 'buggy', text: 'Buggy', short: 'Bug' }, { value: 'fixed', text: 'AI-Fixed ✓', short: 'Fixed ✓', accent: true }, { value: 'wipe', text: 'Wipe', accent: true }]} />
      </>}
    </PillDock>

    {toast && <div role="status" className="absolute left-1/2 top-14 z-[60] -translate-x-1/2 rounded-full border border-white/15 bg-[#1b1d1d]/95 px-4 py-2 text-sm text-stone-100 shadow-2xl backdrop-blur [animation:liveshot-fade_.18s_ease-out]">{toast}</div>}
  </div>;
}

function LiveDot({ state, transport, status, fixed, wakeMs }: { state: string; transport?: string; status: { busy: boolean; latency?: number }; fixed: boolean; wakeMs?: number }) {
  const liveish = state === 'LIVE' || fixed;
  const label = fixed ? 'AI-FIXED · LIVE' : state === 'LIVE' ? transport === 'proxy' ? 'LIVE · 60fps' : status.busy ? 'LIVE · working' : status.latency !== undefined ? `LIVE · ${status.latency} ms` : 'LIVE' : state === 'WAKING' ? 'CONNECTING' : 'SCREENSHOT';
  const showWake = !fixed && state === 'LIVE' && wakeMs !== undefined;
  const [lastWake, setLastWake] = useState(wakeMs);
  if (wakeMs !== undefined && wakeMs !== lastWake) setLastWake(wakeMs);
  return <span role="status" className={`inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 font-mono text-[10px] tracking-wider transition-colors duration-500 ${liveish ? 'bg-lime-300/10 text-lime-200' : 'bg-white/[.04] text-stone-400'}`}>
    <span className={`h-1.5 w-1.5 rounded-full ${liveish ? 'animate-pulse bg-lime-300 shadow-[0_0_8px_#bef264]' : state === 'WAKING' ? 'animate-pulse bg-stone-300' : 'bg-stone-500'}`} />{label}
    {state === 'LIVE' && !fixed && lastWake !== undefined && <span title="Time from your click to a live copy" className={`inline-block overflow-hidden text-lime-200/60 transition-[max-width,opacity] duration-700 ease-out ${showWake ? 'max-w-24 opacity-100' : 'max-w-0 opacity-0'}`}>&nbsp;· {lastWake}ms</span>}
  </span>;
}

/** The capture's note as the room's title. Click to edit; Enter or blur saves, Escape cancels. */
function NoteTitle({ note, onSave }: { note?: string; onSave: (note: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const title = note || 'Untitled bug';
  async function commit() {
    const next = draft.trim(); setEditing(false);
    if (next === (note ?? '').trim()) return;
    setSaving(true); try { await onSave(next); } finally { setSaving(false); }
  }
  if (editing) return <input autoFocus value={draft} maxLength={280} aria-label="Bug note" placeholder="What went wrong?" onChange={event => setDraft(event.target.value)} onBlur={() => void commit()}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } if (event.key === 'Escape') { event.preventDefault(); setEditing(false); } }}
    className="h-7 min-w-0 flex-1 rounded-md border border-lime-200/40 bg-white/[.04] px-2 text-[13px] font-medium text-stone-100 outline-none placeholder:text-stone-600 focus:border-lime-200/70" />;
  return <h1 className="min-w-0 truncate text-[13px] font-medium text-stone-100">
    <button type="button" onClick={() => { setDraft(note ?? ''); setEditing(true); }} title="Edit the note" className={`group max-w-full truncate rounded px-1 -mx-1 text-left transition hover:bg-white/[.06] ${saving ? 'opacity-60' : ''} ${note ? '' : 'text-stone-400'}`}>
      {title}<span aria-hidden className="ml-1.5 text-[11px] text-stone-600 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">✎</span>
    </button>
  </h1>;
}

/** You are in a branch forked from an earlier step, not at the captured moment. */
function BranchChip({ step, onBack }: { step: number; onBack: () => void }) {
  return <span className="hidden h-6 shrink-0 items-center overflow-hidden whitespace-nowrap rounded-full border border-sky-300/30 bg-sky-300/10 font-mono text-[10px] tracking-wider text-sky-200 sm:inline-flex [animation:liveshot-fade_.2s_ease-out]">
    <span className="flex items-center gap-1.5 pl-2.5 pr-2"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" /></svg>BRANCH · STEP #{step}</span>
    <button type="button" onClick={onBack} title="Leave this branch and return to the captured moment in a fresh copy" className="h-full border-l border-sky-300/25 px-2 normal-case tracking-normal text-sky-100/80 transition hover:bg-sky-300/15 hover:text-white">Back to captured moment</button>
  </span>;
}

/** While a branch boots: the screen as it was at that step (never the final still), under a soft veil. Cross-fades away once live. */
function BranchVeil({ captureId, steps, step, initialThumb, visible }: { captureId: string; steps: RecordedStep[]; step: number; initialThumb: boolean; visible: boolean }) {
  const shot = steps.filter(s => s.n <= step && s.hasThumb).at(-1);
  const image = shot ? `/api/captures/${captureId}/steps/${shot.n}` : initialThumb ? `/api/captures/${captureId}/steps/0` : undefined;
  return <div aria-hidden className={`pointer-events-none absolute inset-0 z-[5] bg-[#0b0d0d] transition-opacity duration-300 ease-out ${visible ? 'opacity-100' : 'opacity-0'}`}>
    {image && <img src={image} alt="" draggable={false} className="h-full w-full select-none object-contain opacity-70 blur-[1px]" />}
  </div>;
}

function Nav({ onNav }: { onNav: (action: NavAction) => void }) {
  const items: [NavAction, string, string][] = [['back', 'Back', 'M15 18l-6-6 6-6'], ['forward', 'Forward', 'M9 6l6 6-6 6'], ['reload', 'Reload', 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6']];
  return <div className="hidden shrink-0 items-center sm:flex">{items.map(([action, label, d]) => <button key={action} onClick={() => onNav(action)} aria-label={label} title={label} className="flex h-7 w-7 items-center justify-center rounded text-stone-400 transition hover:bg-white/10 hover:text-white"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg></button>)}</div>;
}

/** Slim timeline along the bottom of the stage: one dot per step, red where something failed. */
function Scrubber({ captureId, steps, signals, selected, playing, onPlay, onSelect, onClose, onBranch }: { captureId: string; steps: RecordedStep[]; signals: Map<number, StepSignal>; selected?: number; playing: boolean; onPlay: () => void; onSelect: (n: number | undefined) => void; onClose: () => void; onBranch?: () => void }) {
  const [hover, setHover] = useState<number>();
  const count = steps.length;
  const index = selected === CAPTURED ? count : steps.findIndex(s => s.n === selected);
  const at = (i: number) => count ? i / count * 100 : 100;
  const preview = hover !== undefined ? steps[hover] : undefined;
  return <div className="absolute inset-x-0 bottom-0 z-40 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-4 pb-3 pt-10 [animation:liveshot-rise_.2s_ease-out]">
    <div className="flex items-center gap-3">
      <button onClick={onPlay} aria-label={playing ? 'Pause replay' : 'Play replay'} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs text-white backdrop-blur hover:bg-white/20">{playing ? '❚❚' : '▶'}</button>
      <div className="relative h-8 min-w-0 flex-1" onPointerLeave={() => setHover(undefined)}>
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-white/15" />
        <div className="absolute left-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-lime-300 transition-[width] duration-500" style={{ width: `${at(Math.max(0, index))}%` }} />
        {steps.map((step, i) => {
          const signal = signals.get(step.n); const bad = !!(signal?.errors || signal?.failures.length); const active = selected === step.n;
          return <button key={step.n} onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(undefined)} onClick={() => onSelect(step.n)} aria-label={`Step ${step.n}: ${describeStep(step)}${bad ? ' (something failed)' : ''}`} aria-current={active}
            className="absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center" style={{ left: `${at(i)}%` }}>
            <span className={`block rounded-full transition-all ${active ? 'h-3.5 w-3.5 ring-2 ring-white' : 'h-2.5 w-2.5'} ${bad ? 'bg-red-500 shadow-[0_0_10px_rgba(239,68,68,.8)]' : i < index ? 'bg-lime-300' : 'bg-stone-400'}`} />
          </button>;
        })}
        <button onClick={() => onSelect(CAPTURED)} aria-label="The captured moment" aria-current={selected === CAPTURED} className="absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center" style={{ left: '100%' }}>
          <span className={`block h-3 w-3 rotate-45 rounded-[2px] ${selected === CAPTURED ? 'bg-lime-300 ring-2 ring-white' : 'bg-stone-300'}`} />
        </button>
        {preview && <div className="pointer-events-none absolute bottom-8 w-44 -translate-x-1/2 overflow-hidden rounded-lg border border-white/15 bg-[#111313] shadow-2xl" style={{ left: `clamp(5.5rem, ${at(hover!)}%, calc(100% - 5.5rem))` }}>
          {preview.hasThumb ? <img src={`/api/captures/${captureId}/steps/${preview.n}`} alt="" className="aspect-[4/3] w-full object-cover" /> : <div className="grid aspect-[4/3] place-items-center text-[10px] text-stone-500">No screenshot</div>}
          <p className="truncate px-2 py-1.5 text-[11px] text-stone-200"><span className="mr-1 font-mono text-stone-500">{preview.n}</span>{describeStep(preview)}</p>
        </div>}
      </div>
      <span className="hidden shrink-0 font-mono text-[10px] text-stone-400 sm:block">{selected === CAPTURED ? 'Captured' : `${index + 1}/${count}`}</span>
      {onBranch && !playing && <button onClick={onBranch} title={`Start a live copy from the moment of step ${selected} and take a different path`} className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-sky-200 px-3 text-[11px] font-semibold text-black shadow-[0_8px_24px_-6px_rgba(125,211,252,.5)] transition hover:bg-sky-100 [animation:liveshot-fade_.15s_ease-out]">
        <span className="max-sm:hidden">Branch from Step #{selected}</span><span className="sm:hidden">Branch #{selected}</span><span aria-hidden>↗</span>
      </button>}
      <button onClick={onClose} aria-label="Close replay" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-stone-400 hover:bg-white/10 hover:text-white">✕</button>
    </div>
  </div>;
}

function StepsList({ steps, recording, signals, firstBug, selected, state, onSelect, onBug, note }: { steps: RecordedStep[]; recording?: PublicRecording; signals: Map<number, StepSignal>; firstBug?: number; selected?: number; state: string; onSelect: (n: number | undefined) => void; onBug: () => void; note?: string }) {
  const bug = firstBug !== undefined ? steps.find(s => s.n === firstBug) : undefined;
  const failure = firstBug !== undefined ? signals.get(firstBug)?.failures[0] : undefined;
  return <div className="mx-auto max-w-3xl p-3">
    {note && <p className="px-2 pb-3 text-[13px] leading-5 text-stone-400">“{note}”<span className="ml-2 text-[11px] text-stone-600">tester’s note</span></p>}
    {bug && <button onClick={onBug} className="mb-2 w-full rounded-lg border border-red-400/25 bg-red-500/[.07] p-3 text-left transition hover:bg-red-500/10">
      <p className="text-[11px] text-red-300">The bug surfaced at step {firstBug}</p>
      <p className="mt-1 text-[13px] text-stone-200">{describeStep(bug)}</p>
      {failure && <p className="mt-1 truncate font-mono text-[11px] text-red-200">{failure.method} {failure.url} → {failure.status ?? 'failed'}</p>}
    </button>}
    <ol>
      {!recording ? <li className="px-3 py-4 text-sm text-stone-500">Loading steps…</li> : !recording.available ? <li className="px-3 py-4 text-sm leading-6 text-stone-500">This capture has no step recording. Steps are recorded in local mode.</li> : !steps.length ? <li className="px-3 py-4 text-sm text-stone-500">The tester captured without interacting.</li> : null}
      {recording && steps.map(step => <StepRow key={step.n} step={step} start={recording.startedAt} active={selected === step.n} bug={step.n === firstBug} signal={signals.get(step.n)} onClick={() => onSelect(step.n)} />)}
      {recording && <li><button onClick={() => onSelect(CAPTURED)} className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition ${selected === CAPTURED ? 'bg-lime-300/10 ring-1 ring-lime-300/30' : 'hover:bg-white/[.04]'}`}>
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] ${state === 'LIVE' ? 'bg-lime-300 text-black' : 'bg-stone-200 text-black'}`}>{state === 'LIVE' ? '●' : '◎'}</span>
        <span className="min-w-0"><span className="block text-[13px] text-stone-100">{state === 'LIVE' ? 'Your live copy' : 'Captured moment'}</span><span className="block text-[11px] text-stone-500">{state === 'LIVE' ? 'Continue from here' : 'Click the screen to take control'}</span></span>
      </button></li>}
    </ol>
  </div>;
}

function StepRow({ step, start, active, bug, signal, onClick }: { step: RecordedStep; start: number; active: boolean; bug: boolean; signal?: StepSignal; onClick: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [active]);
  return <li ref={ref}><button onClick={onClick} className={`group flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition ${active ? 'bg-lime-300/10 ring-1 ring-lime-300/30' : 'hover:bg-white/[.04]'}`}>
    <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${bug ? 'bg-red-400 text-black' : active ? 'bg-lime-300 text-black' : 'bg-white/10 text-stone-300'}`}>{step.n}</span>
    <span className="min-w-0 flex-1">
      <span className="block text-[13px] leading-5 text-stone-100">{describeStep(step)}</span>
      <span className="flex flex-wrap items-center gap-x-2 font-mono text-[10px] text-stone-500"><span>{relativeTime(step.t, start)}</span>{step.target?.testId && <span className="truncate text-stone-600">[{step.target.testId}]</span>}</span>
      {(signal?.failures.length || signal?.errors) ? <span className="mt-1 flex flex-wrap gap-1.5">{signal.failures.map((f, i) => <span key={i} className="rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-200">{f.status ?? f.failure}</span>)}{signal.errors ? <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-200">✕ {signal.errors} error{signal.errors > 1 ? 's' : ''}</span> : null}</span> : null}
    </span>
  </button></li>;
}

/** The screen the tester saw right before the step, with a cursor that travels to where they acted. */
function Replay({ captureId, steps, n, initialThumb, onExit, live, width, height }: { captureId: string; steps: RecordedStep[]; n?: number; initialThumb: boolean; onExit: () => void; live: boolean; width: number; height: number }) {
  const index = steps.findIndex(s => s.n === n); const step = steps[index];
  const previous = steps.slice(0, index).reverse().find(s => s.hasThumb);
  const image = previous ? `/api/captures/${captureId}/steps/${previous.n}` : initialThumb ? `/api/captures/${captureId}/steps/0` : step?.hasThumb ? `/api/captures/${captureId}/steps/${step.n}` : undefined;
  const point = useMemo(() => { for (let i = index; i >= 0; i--) { const s = steps[i]; if (s?.x !== undefined && s.y !== undefined) return { x: s.x, y: s.y }; } return { x: width / 2, y: height / 2 }; }, [index, steps, width, height]);
  if (!step) return null;
  return <div className="absolute inset-0 z-20 bg-[#080909]">
    {image ? <img src={image} alt={`Screen before step ${step.n}`} draggable={false} className="h-full w-full select-none object-contain" /> : <div className="grid h-full place-items-center text-sm text-stone-500">No screenshot for this step.</div>}
    <div className="pointer-events-none absolute inset-0 bg-black/10" />
    <div className="pointer-events-none absolute z-10 transition-[left,top] duration-700 ease-[cubic-bezier(.2,.8,.2,1)]" style={{ left: `${point.x / width * 100}%`, top: `${point.y / height * 100}%` }}>
      {step.action === 'click' && <span key={step.n} className="absolute -left-5 -top-5 h-10 w-10 rounded-full border-2 border-lime-300 opacity-0 [animation:liveshot-click_.9s_.55s_ease-out_1]" />}
      <svg width="22" height="22" viewBox="0 0 24 24" className="-ml-[3px] -mt-[2px] drop-shadow-[0_2px_6px_rgba(0,0,0,.6)]"><path d="M4 2l16 9.5-7 1.6 4.2 7.4-2.6 1.5-4.2-7.4L5 19.6z" fill="#f5f5f4" stroke="#0a0a0a" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      {step.action === 'type' && <span className="absolute left-5 top-5 whitespace-nowrap rounded-md bg-lime-200 px-2 py-1 font-mono text-xs text-black shadow-lg">⌨ {step.text}</span>}
      {step.action === 'key' && <span className="absolute left-5 top-5 whitespace-nowrap rounded-md border border-white/30 bg-[#1b1d1d] px-2 py-1 font-mono text-xs text-stone-100 shadow-lg">{step.key}</span>}
    </div>
    <div className="absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/70 to-transparent px-4 pb-6 pt-3">
      <span className="rounded bg-lime-300 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-black">STEP {step.n}/{steps.length}</span>
      <span className="min-w-0 truncate text-sm text-white">{describeStep(step)}</span>
      <button onClick={onExit} className="pointer-events-auto ml-auto shrink-0 rounded-full border border-white/25 bg-black/40 px-3 py-1 text-[11px] text-stone-100 hover:bg-black/60">{live ? 'Back to your copy' : 'Back to captured moment'}</button>
    </div>
  </div>;
}

/** Sits low on the stage, clear of the app's own header and announcement bar. */
function TakeControlHint() {
  return <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center pb-5">
    <span className="flex items-center gap-2.5 whitespace-nowrap rounded-full border border-lime-200/30 bg-[#0d110c]/80 py-1.5 pl-3 pr-3.5 text-xs font-medium text-lime-100 shadow-[0_10px_40px_-8px_rgba(0,0,0,.8),0_0_24px_-6px_rgba(190,242,100,.35)] backdrop-blur-md [animation:liveshot-bob_2.4s_ease-in-out_infinite]"><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-lime-300/60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-lime-300" /></span>Click anywhere to take control</span>
  </div>;
}

function WakingOverlay({ branchStep }: { branchStep?: number }) {
  const lines = branchStep !== undefined ? [`Rewinding to step #${branchStep}…`, 'Replaying the server calls up to that step…', 'Opening your branch…'] : ['Restoring server state…', 'Starting your private copy…', 'Reopening the captured screen…'];
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI(n => Math.min(n + 1, lines.length - 1)), 1400); return () => clearInterval(t); }, [lines.length]);
  return <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-black/30 backdrop-grayscale-[.6]">
    <div className="absolute inset-x-0 h-24 bg-gradient-to-b from-transparent via-lime-300/15 to-transparent [animation:liveshot-scan_1.6s_linear_infinite]" />
    <div className="absolute inset-0 grid place-items-center"><span className="rounded-full border border-lime-200/30 bg-black/70 px-4 py-2 font-mono text-xs tracking-wide text-lime-100 backdrop-blur">{lines[i]}</span></div>
  </div>;
}

function CapturedServer({ logs, state }: { logs?: string; state?: unknown }): ReactNode {
  return <div className="grid gap-4 lg:grid-cols-2">
    <section><h3 className="mb-2 text-xs text-stone-400">Server state at the captured moment</h3><pre className="max-h-[28vh] overflow-auto rounded border border-white/10 bg-black/30 p-3 font-mono text-[11px] leading-5 text-stone-300">{state ? JSON.stringify(state, null, 2) : 'Not recorded.'}</pre></section>
    <section><h3 className="mb-2 text-xs text-stone-400">Server logs</h3><pre className="max-h-[28vh] overflow-auto whitespace-pre-wrap break-all rounded border border-white/10 bg-black/30 p-3 font-mono text-[11px] leading-5 text-stone-400">{logs || 'No logs were recorded.'}</pre><p className="mt-2 text-xs text-stone-500">Take control of the screenshot to see what the server does next.</p></section>
  </div>;
}

