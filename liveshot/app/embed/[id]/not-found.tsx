export default function EmbedNotFound() {
  return <div className="fixed inset-0 grid place-items-center bg-[#121414] p-4 text-center">
    <div>
      <p className="font-mono text-[10px] tracking-[.22em] text-stone-500">LIVESHOT</p>
      <p className="mt-2 text-sm text-stone-300">This capture no longer exists.</p>
      <p className="mt-1 text-xs text-stone-500">It may have expired or the server was restarted.</p>
    </div>
  </div>;
}
