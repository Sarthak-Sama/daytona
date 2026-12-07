'use client';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** True when the dock has too little room for labels: buttons then show only their icons (label stays as aria-label/tooltip). */
const CompactContext = createContext(false);
export const useDockCompact = () => useContext(CompactContext);

const paths: Record<string, string> = {
  replay: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  xray: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16',
  devtools: 'M8 9l-3 3 3 3M16 9l3 3-3 3M13.5 6l-3 12',
  detective: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  snap: 'M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  export: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14',
  more: 'M8 7h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM4 16V5a1 1 0 0 1 1-1h11',
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths | string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[name]} /></svg>;
}

/**
 * Floating glass dock, bottom-centre. Rises above the DevTools drawer when it is open.
 * Controls never wrap: when the labelled dock would not fit (e.g. the Detective drawer is open) it collapses to icons.
 */
export default function PillDock({ raised, shifted, children }: { raised?: boolean; shifted?: boolean; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(false); compactRef.current = compact;
  const natural = useRef(0);
  const check = useRef(() => {});
  check.current = () => {
    const outer = nav.current, inner = bar.current; if (!outer || !inner) return;
    const style = getComputedStyle(outer);
    const room = outer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (!compactRef.current) natural.current = inner.scrollWidth;
    const next = natural.current > room + 0.5;
    if (next !== compactRef.current) setCompact(next);
  };
  // Measure after every render (children change: e.g. the Buggy/Fixed switch appears) and on every resize.
  useLayoutEffect(() => { check.current(); });
  useEffect(() => {
    const outer = nav.current; if (!outer) return;
    const observer = new ResizeObserver(() => check.current()); observer.observe(outer);
    return () => observer.disconnect();
  }, []);
  return <nav ref={nav} aria-label="Bug room tools" className={`pointer-events-none absolute inset-x-0 z-50 flex justify-center px-3 transition-[bottom,padding] ${shifted ? 'lg:pr-[492px]' : ''} duration-300 ease-[cubic-bezier(.2,.8,.2,1)]`} style={{ bottom: raised ? 'calc(max(46vh, 260px) + 12px)' : '1.25rem' }}>
    <div ref={bar} data-compact={compact || undefined} className="pointer-events-auto flex max-w-full shrink-0 flex-nowrap items-center gap-0.5 overflow-visible whitespace-nowrap rounded-full border border-white/[.09] bg-[#151717]/75 p-1 shadow-[0_20px_60px_-15px_rgba(0,0,0,.9),inset_0_1px_0_rgba(255,255,255,.06)] backdrop-blur-2xl backdrop-saturate-150">
      <CompactContext.Provider value={compact}>{children}</CompactContext.Provider>
    </div>
  </nav>;
}

/** A segmented switch that lives in the dock (e.g. Buggy / AI-Fixed / Wipe). Uses its short labels when the dock is compact. */
export function DockSegmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; text: string; short?: string; accent?: boolean }[]; onChange: (value: T) => void }) {
  const compact = useDockCompact();
  return <div role="radiogroup" aria-label={label} className="flex shrink-0 flex-nowrap items-center whitespace-nowrap rounded-full bg-white/[.04] p-0.5 text-xs">
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} aria-label={option.text} title={option.text} onClick={() => onChange(option.value)}
      className={`h-8 shrink-0 whitespace-nowrap rounded-full transition ${compact ? 'px-2.5' : 'px-3'} ${value === option.value ? option.accent ? 'bg-lime-200 font-medium text-black' : 'bg-white/15 text-stone-100' : 'text-stone-400 hover:text-stone-100'}`}>{compact ? option.short ?? option.text : option.text}</button>)}
  </div>;
}

export function PillButton({ icon, label, active, disabled, title, badge, caret, onClick }: { icon: string; label: string; active?: boolean; disabled?: boolean; title?: string; badge?: ReactNode; caret?: boolean; onClick: () => void }) {
  const compact = useDockCompact();
  const labelClass = compact ? 'sr-only' : 'hidden whitespace-nowrap md:inline';
  return <button type="button" onClick={onClick} disabled={disabled} aria-pressed={caret ? undefined : !!active} aria-expanded={caret ? !!active : undefined} aria-label={label} title={title ?? label}
    className={`relative flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-35 ${compact ? '' : 'md:px-3'} ${active ? 'bg-white/[.12] text-white' : 'text-stone-300 hover:bg-white/[.06] hover:text-white'}`}>
    <Icon name={icon} />
    <span className={labelClass}>{label}</span>
    {caret && !compact && <span className="hidden text-[9px] text-stone-500 md:inline" aria-hidden>▾</span>}
    {badge && <span className={`flex shrink-0 items-center ${compact ? 'absolute right-0.5 top-0.5' : 'max-md:absolute max-md:right-1 max-md:top-1'}`}>{badge}</span>}
  </button>;
}

export function PillDivider() { return <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-white/10" />; }

/** A menu that opens upwards from a dock button and closes on outside click. */
export function DockMenu({ children, onClose, wide }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const onDown = (event: PointerEvent) => { if (ref.current && !ref.current.parentElement?.contains(event.target as Node)) close.current(); };
    window.addEventListener('pointerdown', onDown); return () => window.removeEventListener('pointerdown', onDown);
  }, []);
  return <div ref={ref} role="menu" className={`absolute bottom-12 right-0 z-50 overflow-hidden rounded-xl border border-white/[.12] bg-[#161818]/95 shadow-2xl backdrop-blur-xl [animation:liveshot-rise_.16s_ease-out] max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:w-auto ${wide ? 'w-80' : 'w-72'}`}>{children}</div>;
}

export function MenuItem({ title, hint, onClick, disabled }: { title: string; hint: string; onClick: () => void; disabled?: boolean }) {
  return <button role="menuitem" disabled={disabled} onClick={onClick} className="block w-full px-4 py-2.5 text-left transition hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"><span className="block text-xs text-stone-100">{title}</span><span className="block text-[11px] text-stone-500">{hint}</span></button>;
}
