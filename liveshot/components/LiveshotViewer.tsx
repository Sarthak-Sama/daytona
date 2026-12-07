'use client';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { InputEvent } from '@/lib/machine/driver';
import { api } from './client-api';
export type Point = { x: number; y: number };
type Frame = { image: string; mime: string; ts: number };
type Props = { stillUrl?: string; sessionId?: string; interactive: boolean; onFirstClick?: (pt: Point) => void; initialClick?: Point | null; onReady?: () => void; onError?: (message: string) => void; waking?: boolean; onInputComplete?: () => void; bare?: boolean; onStatus?: (status: { busy: boolean; latency?: number }) => void; controls?: MutableRefObject<ViewerControls | null>; mode?: 'tester' | 'viewer'; onSize?: (size: { width: number; height: number }) => void; onLive?: (live: boolean) => void };
type Queued = { event: InputEvent; gen: number; session: string };
export type NavAction = 'back' | 'forward' | 'reload';
export type ViewerControls = { nav: (action: NavAction) => void };
const keys: Record<string,string> = { Enter: 'enter', Backspace: 'backspace', Tab: 'tab', Escape: 'escape', Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end' };
export default function LiveshotViewer({ stillUrl, sessionId, interactive, onFirstClick, initialClick, onReady, onError, waking, onInputComplete, bare = false, onStatus, controls, mode = 'viewer', onSize, onLive }: Props) {
  const tester = mode === 'tester';
  const [src, setSrc] = useState(stillUrl || '');
  const [busy, setBusy] = useState(false);
  const [latency, setLatency] = useState<number>();
  const [mobileText, setMobileText] = useState('');
  const [error, setError] = useState('');
  const [ripple, setRipple] = useState<{x:number;y:number;id:number}>();
  const img = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pending = useRef(0);
  const timestamp = useRef(0);
  const generation = useRef(0);
  const buffer = useRef('');
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const lastScroll = useRef(0);
  const streaming = useRef(false);
  const lastPaint = useRef(0);
  const awaiting = useRef<{start:number;ack?:number}|null>(null);
  const [live, setLive] = useState(false);
  // Inputs are queued and sent strictly in order, one at a time, so rapid clicks are never dropped.
  const queue = useRef<Queued[]>([]);
  const draining = useRef(false);
  // Size of the frame being shown. Kept apart from the <img> so clicks still map while a new frame decodes.
  const natural = useRef<{ width: number; height: number } | null>(null);
  const callbacks = useRef({ onReady, onError, onInputComplete, onSize, onLive }); callbacks.current = { onReady, onError, onInputComplete, onSize, onLive };
  const measure = useCallback((width: number, height: number) => {
    if (!width || !height) return;
    const prev = natural.current; if (prev?.width === width && prev.height === height) return;
    natural.current = { width, height }; callbacks.current.onSize?.({ width, height });
  }, []);
  const initial = useRef(initialClick); initial.current = initialClick;
  // Input-to-pixels latency: settled by the first frame (or "unchanged" tick) taken after the server performed the input.
  const settle = useCallback((ts: number) => {
    const wait = awaiting.current; if (wait?.ack === undefined || ts < wait.ack) return;
    awaiting.current = null;
    const elapsed = Math.round((lastPaint.current > wait.start ? lastPaint.current : performance.now()) - wait.start);
    if (elapsed < 5000) setLatency(elapsed);
  }, []);
  const showFrame = useCallback(async (frame: Frame, gen: number) => {
    if (gen !== generation.current || frame.ts < timestamp.current) return;
    const source = `data:${frame.mime};base64,${frame.image}`;
    const loaded = await new Promise<HTMLImageElement>((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('The frame could not load.')); image.src = source; });
    if (gen !== generation.current || frame.ts < timestamp.current) return;
    timestamp.current = frame.ts; measure(loaded.naturalWidth, loaded.naturalHeight); setSrc(source); lastPaint.current = performance.now();
    settle(frame.ts);
  }, [settle, measure]);
  const refresh = useCallback(async () => {
    if (!sessionId || pending.current || streaming.current) return;
    const gen = generation.current;
    pending.current++; setBusy(true);
    const start = performance.now();
    try { await showFrame(await api<Frame>(`/api/sessions/${sessionId}/frame`), gen); setLatency(Math.round(performance.now()-start)); }
    catch (err) { if(gen===generation.current) setError((err as Error).message); }
    finally { pending.current--; if(gen===generation.current) setBusy(false); }
  }, [sessionId, showFrame]);
  const perform = useRef<(item: Queued) => Promise<void>>(async () => {});
  perform.current = async ({ event, gen, session }) => {
    setBusy(true); const start = performance.now();
    try {
      // Decided when the input is sent, not when it was queued: the stream may have come up or dropped meanwhile.
      if (streaming.current) {
        // Live stream: the server only performs the input; the resulting pixels arrive on the stream.
        const ack = await api<{ts:number}>(`/api/sessions/${session}/input?stream=1`, { method:'POST', body: JSON.stringify(event) });
        if (gen === generation.current) { awaiting.current = { start, ack: ack.ts }; if (timestamp.current >= ack.ts) settle(timestamp.current); }
      } else {
        const frame = await api<Frame>(`/api/sessions/${session}/input`, { method:'POST', body: JSON.stringify(event) }); await showFrame(frame, gen);
        if (gen === generation.current) { setLatency(Math.round(performance.now()-start)); timers.current.push(setTimeout(() => { if (gen === generation.current) void refresh(); }, 900)); }
      }
      if (gen === generation.current) { setError(''); callbacks.current.onInputComplete?.(); }
    } catch (err) { if (gen === generation.current) { setError((err as Error).message); callbacks.current.onError?.((err as Error).message); } }
  };
  const drain = useCallback(async () => {
    if (draining.current) return; draining.current = true;
    try {
      while (queue.current.length) {
        const item = queue.current.shift()!;
        if (item.gen === generation.current) await perform.current(item);
        if (item.gen === generation.current) { pending.current = Math.max(0, pending.current - 1); setBusy(pending.current > 0); }
      }
    } finally { draining.current = false; }
  }, []);
  const send = useCallback((event: InputEvent) => {
    if (!sessionId || !interactive) return;
    pending.current++;
    queue.current.push({ event, gen: generation.current, session: sessionId });
    void drain();
  },[sessionId,interactive,drain]);
  const flush = useCallback(() => {if(typingTimer.current) clearTimeout(typingTimer.current); if(buffer.current){const text=buffer.current;buffer.current='';send({type:'type',text});}},[send]);
  useEffect(() => {
    const gen=++generation.current; timestamp.current=0; pending.current=0; queue.current=[]; natural.current=null; setError('');
    if(!sessionId) {setSrc(stillUrl || '');return;}
    let cancelled=false;
    (async()=>{setBusy(true);try{await showFrame(await api<Frame>(`/api/sessions/${sessionId}/frame`),gen);if(cancelled)return; callbacks.current.onReady?.();if(initial.current){const point=initial.current;initial.current=null;const frame=await api<Frame>(`/api/sessions/${sessionId}/input`,{method:'POST',body:JSON.stringify({type:'click',...point})});await showFrame(frame,gen);callbacks.current.onInputComplete?.();for(const delay of [900])timers.current.push(setTimeout(()=>{if(gen===generation.current)void refresh();},delay));}box.current?.focus({preventScroll:true});}catch(err){if(!cancelled)callbacks.current.onError?.((err as Error).message);}finally{if(!cancelled)setBusy(false);}})();
    return()=>{cancelled=true;generation.current++;timers.current.forEach(clearTimeout);if(typingTimer.current)clearTimeout(typingTimer.current);buffer.current='';};
  },[sessionId,stillUrl,showFrame,refresh]);
  useEffect(()=>{if(!interactive||!sessionId)return;const interval=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},2000);return()=>clearInterval(interval);},[interactive,sessionId,refresh]);
  if (controls) controls.current = { nav: action => { flush(); send({ type: 'nav', action }); } };
  const status = useRef(onStatus); status.current = onStatus;
  useEffect(() => { status.current?.({ busy, latency }); }, [busy, latency]);
  // React registers wheel listeners as passive, so preventDefault there cannot stop the page scrolling.
  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  wheel.current = event => {
    // The snapshot owns the wheel: never let it scroll the page, even at the remote page's ends or before it is live.
    event.preventDefault();
    if (!interactive) return;
    const pt = point(event.clientX, event.clientY); if (!pt) return;
    if (Date.now() - lastScroll.current < 250) return;
    lastScroll.current = Date.now(); flush();
    send({ type: 'scroll', ...pt, direction: event.deltaY > 0 ? 'down' : 'up', amount: Math.max(1, Math.min(5, Math.round(Math.abs(event.deltaY) / 80))) });
  };
  useEffect(() => {
    const element = box.current; if (!element) return;
    const listener = (event: WheelEvent) => wheel.current(event);
    element.addEventListener('wheel', listener, { passive: false });
    return () => element.removeEventListener('wheel', listener);
  }, []);
  // Live frames by long-poll: the request is already waiting when a new frame exists, so pixels arrive as soon as they are taken.
  // The 2 s polling above stays as the fallback whenever this loop is failing.
  useEffect(()=>{
    if(!interactive||!sessionId)return;
    const gen=generation.current; const controller=new AbortController(); let stopped=false;
    const pause=(ms:number)=>new Promise<void>(resolve=>{timers.current.push(setTimeout(resolve,ms));});
    const down=()=>{streaming.current=false;setLive(false);callbacks.current.onLive?.(false);};
    (async()=>{
      let failures=0;
      while(!stopped&&gen===generation.current){
        if(document.visibilityState!=='visible'){down();await pause(400);continue;}
        try{
          const response=await fetch(`/api/sessions/${sessionId}/frame?after=${timestamp.current}`,{cache:'no-store',signal:controller.signal});
          if(!response.ok)throw new Error('frame');
          const data=await response.json() as Frame|{ts:number;same:true};
          if(stopped||gen!==generation.current)break;
          failures=0; if(!streaming.current){streaming.current=true;setLive(true);callbacks.current.onLive?.(true);}
          if('image' in data) await showFrame(data,gen).catch(()=>{timestamp.current=Math.max(timestamp.current,data.ts);});
          else if(data.ts>timestamp.current){timestamp.current=data.ts;settle(data.ts);}
        }catch{ if(stopped)break; down(); failures++; await pause(Math.min(2500,400*failures)); }
      }
    })();
    return()=>{stopped=true;controller.abort();down();awaiting.current=null;};
  },[interactive,sessionId,showFrame,settle]);
  /** The picture's real on-screen rectangle: object-contain letterboxes it inside the <img> box. */
  function drawn() {
    const image = img.current; if (!image) return null;
    const width = natural.current?.width || image.naturalWidth, height = natural.current?.height || image.naturalHeight;
    if (!width || !height) return null;
    const rect = image.getBoundingClientRect(); if (!rect.width || !rect.height) return null;
    const scale = Math.min(rect.width / width, rect.height / height);
    const w = width * scale, h = height * scale;
    return { left: rect.left + (rect.width - w) / 2, top: rect.top + (rect.height - h) / 2, w, h, width, height };
  }
  /** Maps a client point to remote page pixels; null when it falls in the letterbox bars. */
  function point(clientX:number,clientY:number):Point|null {
    const g = drawn(); if (!g) return null;
    const fx = (clientX - g.left) / g.w, fy = (clientY - g.top) / g.h;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    return { x: Math.min(g.width - 1, Math.max(0, Math.floor(fx * g.width))), y: Math.min(g.height - 1, Math.max(0, Math.floor(fy * g.height))) };
  }
  const label = tester
    ? (interactive ? 'The app under test, live. Click and type to use it.' : waking ? 'Connecting to the app under test.' : 'The app under test is frozen after a capture.')
    : (interactive ? 'Interactive remote shop. Click the image, then type to control it.' : 'Captured shop. Click to wake a private copy.');
  const hint = tester
    ? (waking ? 'Connecting…' : interactive ? 'Click & type directly in the app' : 'Frozen after capture')
    : (waking ? 'Waking this moment up…' : interactive ? 'Click & type directly on the image' : 'A captured moment. Click anywhere to continue.');
  return <div className={bare?'h-full w-full':'mx-auto w-full max-w-[1050px]'}>
    <div className={bare?'relative h-full w-full overflow-hidden':`relative overflow-hidden rounded-sm border bg-[#080909] p-2 shadow-2xl shadow-black/30 transition-colors duration-500 md:p-3 ${interactive?'border-lime-300/35':'border-white/15'}`}>
      {!bare&&<NavBar disabled={!interactive} onNav={action=>{flush();send({type:'nav',action});}} className="mb-2"/>}
      <div className={`absolute inset-x-0 top-0 z-10 h-0.5 bg-lime-300 transition-opacity ${busy?'animate-pulse opacity-100':'opacity-0'}`} />
      <div ref={box} tabIndex={0} role="application" aria-label={label} className={bare?'relative h-full w-full overflow-hidden overscroll-contain outline-none':'relative mx-auto aspect-[4/3] w-full max-w-[1024px] overflow-hidden overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-lime-200'} onPointerDown={event=>{if(waking)return; event.preventDefault();box.current?.focus({preventScroll:true});const pt=point(event.clientX,event.clientY);if(!pt||!box.current)return;flush();const r=box.current.getBoundingClientRect();setRipple({x:event.clientX-r.left,y:event.clientY-r.top,id:Date.now()});timers.current.push(setTimeout(()=>setRipple(undefined),500));if(interactive)send({type:'click',...pt,button:event.button===2?'right':'left'});else onFirstClick?.(pt);}} onContextMenu={event=>event.preventDefault()} onKeyDown={event=>{if(!interactive){if(event.key==='Enter'||event.key===' '){event.preventDefault();onFirstClick?.({x:0,y:0});}return;}const modifiers=[event.ctrlKey?'ctrl':'',event.metaKey?'meta':'',event.altKey?'alt':'',event.shiftKey?'shift':''].filter(Boolean);if(keys[event.key]||((event.ctrlKey||event.metaKey||event.altKey)&&event.key.length===1)){event.preventDefault();flush();send({type:'key',key:keys[event.key]||event.key.toLowerCase(),modifiers});}else if(event.key.length===1){event.preventDefault();buffer.current+=event.key;if(typingTimer.current)clearTimeout(typingTimer.current);typingTimer.current=setTimeout(flush,150);}}} >
        {src?<img ref={img} src={src} alt={tester?'The app under test':'The captured shop screen'} onLoad={event=>measure(event.currentTarget.naturalWidth,event.currentTarget.naturalHeight)} draggable={false} className={`block h-full w-full select-none object-contain transition-opacity duration-150 ${interactive?'cursor-default':'cursor-pointer'}`} />:<div className="flex h-full items-center justify-center font-mono text-xs text-stone-500">Connecting to the machine…</div>}
        {ripple&&<span key={ripple.id} aria-hidden="true" className="pointer-events-none absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border border-lime-300/50 [animation-iteration-count:1]" style={{left:ripple.x,top:ripple.y}}/>}
      </div>
    </div>
    {!bare&&<><div className="mt-3 flex min-h-5 items-center justify-between gap-3 font-mono text-[10px] uppercase tracking-wider text-stone-500"><span>{hint}</span><span>{live?<><span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-lime-300 align-middle"/>LIVE{latency!==undefined?` · ${latency} ms`:''}</>:busy?'WORKING':latency!==undefined?`${latency} ms`:(natural.current?`${natural.current.width} × ${natural.current.height}`:'1024 × 768')}</span></div>
    {error&&<p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}</>}
    {interactive&&<form className="mt-3 hidden gap-2 [@media(pointer:coarse)]:flex" onSubmit={event=>{event.preventDefault();flush();if(mobileText)send({type:'type',text:mobileText});setMobileText('');}}><input aria-label="Text to type in remote shop" value={mobileText} onChange={event=>setMobileText(event.target.value)} placeholder={tester?'Type into the app…':'Type into the shop…'} className="min-w-0 flex-1 rounded border border-white/20 bg-white/5 p-3 text-sm outline-none focus:border-lime-300"/><button className="rounded bg-lime-200 px-4 text-sm font-medium text-black">Send</button></form>}
  </div>;
}

const navButtons: { action: NavAction; label: string; icon: string }[] = [
  { action: 'back', label: 'Back', icon: 'M15 18l-6-6 6-6' },
  { action: 'forward', label: 'Forward', icon: 'M9 6l6 6-6 6' },
  { action: 'reload', label: 'Reload', icon: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6' },
];
/** Browser controls for the remote page. Disabled until the viewer controls a live copy. */
export function NavBar({ onNav, disabled, className = '', children }: { onNav: (action: NavAction) => void; disabled?: boolean; className?: string; children?: React.ReactNode }) {
  return <div className={`flex h-9 items-center gap-1 rounded-md border border-white/10 bg-[#121414] px-1.5 ${className}`}>
    {navButtons.map(b => <button key={b.action} type="button" disabled={disabled} onClick={() => onNav(b.action)} aria-label={b.label} title={disabled ? 'Take control to use the browser controls' : b.label} className="flex h-7 w-7 items-center justify-center rounded text-stone-300 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={b.icon} /></svg></button>)}
    {children}
  </div>;
}
