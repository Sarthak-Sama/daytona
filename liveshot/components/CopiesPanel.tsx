'use client';
export type Copy = { label: string; kind: string; status: string };
/** Everyone who stepped into this moment: one private copy each. `compact` fits inside a menu. */
export default function CopiesPanel({ captureId, sessions, compact = false }: { captureId: string; sessions: Copy[]; compact?: boolean }) {
  return <section aria-label="Private copies" className={compact ? '' : 'border-t border-white/10 pt-6'}>
    <div className={`flex items-center justify-between ${compact ? 'mb-2' : 'mb-5'}`}><h2 className={compact ? 'text-[11px] text-stone-400' : 'font-mono text-[11px] tracking-[.18em] text-stone-400'}>{compact ? 'Private copies' : 'PRIVATE COPIES'}</h2><span className="font-mono text-xs text-stone-500">{String(sessions.length).padStart(2, '0')}</span></div>
    <div className={`${compact ? 'max-h-40 space-y-2 overflow-y-auto' : 'space-y-4'}`}>{sessions.length ? sessions.map((copy, index) => <div key={index} className={`flex items-center justify-between gap-3 ${compact ? 'text-xs' : 'text-sm'}`}><span className="flex items-center gap-3"><span className={`h-1.5 w-1.5 rounded-full ${copy.status === 'ready' ? 'bg-lime-200' : copy.status === 'error' ? 'bg-red-300' : 'bg-stone-600'}`} />{copy.kind === 'ai' ? 'AI Detective' : copy.label}</span><span className="font-mono text-[10px] uppercase text-stone-500">{copy.status}</span></div>) : <p className="text-sm leading-6 text-stone-500">No one has stepped inside yet.</p>}</div>
    <a href={`/s/${captureId}`} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-2 text-stone-300 transition hover:text-lime-200 ${compact ? 'mt-3 text-xs' : 'mt-5 min-h-10 text-sm'}`}>＋ Open a new copy in a tab <span className="text-stone-600">↗</span></a>
  </section>;
}
