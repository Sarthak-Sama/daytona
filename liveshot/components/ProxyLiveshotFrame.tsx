'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import LiveshotViewer, { type Point, type ViewerControls } from './LiveshotViewer';
import type { ViewState } from './StateBadge';
import type { Transport } from './useCopySession';

export type ShimMessage =
  | { source: 'liveshot-shim'; type: 'ready' }
  | { source: 'liveshot-shim'; type: 'console'; level: 'log' | 'info' | 'warn' | 'error' | 'debug'; text: string }
  | { source: 'liveshot-shim'; type: 'step'; action: 'click'; x: number; y: number; target?: { label: string; testId?: string; role?: string; tag: string; text?: string } }
  | { source: 'liveshot-shim'; type: 'network'; method: string; url: string; status?: number };

export type Fit = { scale: number; left: number; top: number; width: number; height: number };

/** Contain-fit of a W×H surface inside an element: the same math object-fit: contain uses for the still. */
export function useFit(ref: RefObject<HTMLElement | null>, width: number, height: number): Fit {
  const [fit, setFit] = useState<Fit>({ scale: 1, left: 0, top: 0, width, height });
  useLayoutEffect(() => {
    const element = ref.current; if (!element) return;
    const measure = () => {
      const bw = element.clientWidth, bh = element.clientHeight; if (!bw || !bh) return;
      const scale = Math.min(bw / width, bh / height);
      setFit({ scale, left: (bw - width * scale) / 2, top: (bh - height * scale) / 2, width: width * scale, height: height * scale });
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [ref, width, height]);
  return fit;
}

/** Map a pointer position over an object-fit: contain image to the capture's CSS pixels. */
export function pointOnImage(image: HTMLImageElement, clientX: number, clientY: number, width: number, height: number): Point {
  const rect = image.getBoundingClientRect();
  const scale = Math.min(rect.width / width, rect.height / height);
  const ox = (rect.width - width * scale) / 2, oy = (rect.height - height * scale) / 2;
  return { x: Math.round(Math.max(0, Math.min(width - 1, (clientX - rect.left - ox) / scale))), y: Math.round(Math.max(0, Math.min(height - 1, (clientY - rect.top - oy) / scale))) };
}

/** Listen to one iframe's shim. Only messages from that exact window count. */
export function useShim(frame: RefObject<HTMLIFrameElement | null>, onMessage: (message: ShimMessage) => void) {
  const handler = useRef(onMessage); handler.current = onMessage;
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data as ShimMessage | undefined;
      if (data && typeof data === 'object' && data.source === 'liveshot-shim') handler.current(data);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [frame]);
}

/** A same-origin proxied copy rendered at the capture's native CSS size and scaled to fit its parent box. */
export function ScaledProxyFrame({ sessionId, width, height, frameRef, visible, interactive, title, onLoadFailure }: { sessionId: string; width: number; height: number; frameRef: RefObject<HTMLIFrameElement | null>; visible: boolean; interactive: boolean; title: string; onLoadFailure?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useFit(box, width, height);
  return <div ref={box} className="absolute inset-0 overflow-hidden" aria-hidden={!visible}>
    <iframe ref={frameRef} src={`/api/sessions/${sessionId}/proxy/`} title={title} tabIndex={interactive ? 0 : -1} onError={onLoadFailure}
      className="absolute left-0 top-0 block origin-top-left border-0 bg-white transition-opacity duration-150 ease-out"
      style={{ width, height, transform: `translate(${fit.left}px, ${fit.top}px) scale(${fit.scale})`, opacity: visible ? 1 : 0, pointerEvents: interactive ? 'auto' : 'none' }} />
  </div>;
}

type Props = {
  stillUrl: string; width: number; height: number;
  sessionId?: string; transport?: Transport; state: ViewState; engaged: boolean;
  firstClick: MutableRefObject<Point | null>;
  onWake: (point?: Point, options?: { silent?: boolean }) => void;
  onReady: () => void; onError: (message: string) => void; onInputComplete?: () => void;
  onStatus?: (status: { busy: boolean; latency?: number }) => void;
  controls?: MutableRefObject<ViewerControls | null>;
  onShim?: (message: ShimMessage) => void;
  imageRef?: RefObject<HTMLImageElement | null>;
};

const READY_TIMEOUT = 25_000;
/** How long the pointer must rest on the still before a copy is booted speculatively. */
const HOVER_INTENT_MS = 180;

/**
 * The captured still that turns into the real app. Hovering boots a copy in the background; the live
 * iframe sits underneath at opacity 0 and cross-fades in only once it is ready and the viewer clicked,
 * then the click that woke it is replayed inside the app. Pixel-streamed copies fall back to LiveshotViewer.
 */
export default function ProxyLiveshotFrame(props: Props) {
  const { stillUrl, width, height, sessionId, transport, state, engaged, firstClick, onWake, onReady, onError, onInputComplete, onStatus, controls, onShim } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const ownImage = useRef<HTMLImageElement>(null);
  const image = props.imageRef ?? ownImage;
  const [shimReady, setShimReady] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number }>();
  const callbacks = useRef({ onReady, onError, onInputComplete, onShim, onStatus }); callbacks.current = { onReady, onError, onInputComplete, onShim, onStatus };
  const proxy = transport !== 'pixels';
  const proxySession = proxy && transport === 'proxy' ? sessionId : undefined;

  // Hover intent: only a pointer that lingers boots a copy in the background. Passing over it does not.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ state, sessionId, onWake }); latest.current = { state, sessionId, onWake };
  const cancelHover = useCallback(() => { if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; } }, []);
  const startHover = useCallback(() => {
    if (hoverTimer.current || latest.current.state !== 'STILL' || latest.current.sessionId) return;
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined;
      const { state: now, sessionId: id, onWake: wake } = latest.current;
      if (now === 'STILL' && !id) wake(undefined, { silent: true });
    }, HOVER_INTENT_MS);
  }, []);
  useEffect(() => cancelHover, [cancelHover]);

  // A new (or no) copy: start over from the still.
  useEffect(() => { setShimReady(false); setRevealed(false); }, [proxySession]);

  useShim(frame, message => {
    if (message.type === 'ready') setShimReady(true);
    else if (message.type === 'step') callbacks.current.onInputComplete?.();
    callbacks.current.onShim?.(message);
  });

  // The shim must say hello in time; otherwise the copy is treated as failed.
  useEffect(() => {
    if (!proxySession || shimReady) return;
    const timer = setTimeout(() => callbacks.current.onError('Your copy did not finish loading. Click to try again.'), READY_TIMEOUT);
    return () => clearTimeout(timer);
  }, [proxySession, shimReady]);

  // Reveal = ready AND clicked. Then replay the click that woke it.
  useEffect(() => {
    if (!proxySession || !shimReady || !engaged || revealed) return;
    setRevealed(true); callbacks.current.onReady(); callbacks.current.onStatus?.({ busy: false });
    const point = firstClick.current; firstClick.current = null;
    const target = frame.current?.contentWindow;
    if (point && target) target.postMessage({ source: 'liveshot-parent', type: 'click', x: point.x, y: point.y }, '*');
    frame.current?.focus({ preventScroll: true });
  }, [proxySession, shimReady, engaged, revealed, firstClick]);

  // Browser controls act on the iframe's own history (it is same-origin).
  useEffect(() => {
    if (!controls || !proxy) return;
    controls.current = { nav: action => { const win = frame.current?.contentWindow; if (!win) return; try { if (action === 'back') win.history.back(); else if (action === 'forward') win.history.forward(); else win.location.reload(); } catch { /* cross-origin navigation: ignore */ } } };
  }, [controls, proxy]);

  const press = useCallback((clientX: number, clientY: number) => {
    const img = image.current; if (!img?.naturalWidth || state === 'WAKING') return;
    const point = pointOnImage(img, clientX, clientY, width, height);
    const rect = img.getBoundingClientRect();
    setRipple({ x: (clientX - rect.left) / rect.width * 100, y: (clientY - rect.top) / rect.height * 100, id: Date.now() });
    cancelHover(); onWake(point);
  }, [image, state, width, height, onWake, cancelHover]);

  if (!proxy) {
    // Pixel transport: identical to the previous viewer. Only hand it the session once the viewer committed.
    return <LiveshotViewer bare stillUrl={stillUrl} sessionId={engaged ? sessionId : undefined} interactive={state === 'LIVE'} waking={state === 'WAKING'} initialClick={firstClick.current} onFirstClick={point => onWake(point)} onReady={onReady} onError={onError} onInputComplete={onInputComplete} onStatus={onStatus} controls={controls} />;
  }

  return <div className="relative h-full w-full overflow-hidden" onPointerEnter={startHover} onPointerMove={startHover} onPointerLeave={cancelHover}>
    {proxySession && <ScaledProxyFrame key={proxySession} sessionId={proxySession} width={width} height={height} frameRef={frame} visible={revealed} interactive={revealed} title="Your live copy of the captured app" onLoadFailure={() => callbacks.current.onError('Your copy could not load. Click to try again.')} />}
    <div role="button" tabIndex={revealed ? -1 : 0} aria-label={state === 'WAKING' ? 'Waking your private copy' : 'Captured screen. Click anywhere to continue from this moment in your own live copy.'} aria-hidden={revealed}
      className={`absolute inset-0 outline-none transition-opacity duration-150 ease-out focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lime-200 ${revealed ? 'pointer-events-none opacity-0' : 'opacity-100'} ${state === 'WAKING' ? 'cursor-progress' : 'cursor-pointer'}`}
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); press(event.clientX, event.clientY); }}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); cancelHover(); onWake(); } }}>
      <img ref={image} src={stillUrl} alt="The captured screen" draggable={false} fetchPriority="high" className="block h-full w-full select-none object-contain" />
      {ripple && <span key={ripple.id} aria-hidden="true" className="pointer-events-none absolute h-9 w-9 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border border-lime-300/60 [animation-iteration-count:1]" style={{ left: `${ripple.x}%`, top: `${ripple.y}%` }} />}
    </div>
  </div>;
}
