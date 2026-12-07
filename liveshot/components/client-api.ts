export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers }, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The machine could not respond. Please try again.');
  return data as T;
}
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type CaptureLink = { id: string; url: string };
/** Captures the tester's live app. Resolves with the capture id and its share path (`/s/<id>`). */
export const captureLiveshot = (note?: string) => api<CaptureLink>('/api/captures', { method: 'POST', body: JSON.stringify(note ? { note } : {}) });
/** Attaches (or replaces) the note on an existing capture. */
export const saveCaptureNote = (id: string, note: string) => api<unknown>(`/api/captures/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ note }) });
export const absoluteUrl = (path: string) => new URL(path, window.location.origin).href;

/**
 * Copies text that may not exist yet. Call it synchronously inside the user gesture:
 * a ClipboardItem built from a promise keeps the gesture's permission (Safari needs this),
 * then falls back to writeText once the text is known.
 */
export async function copyText(text: string | Promise<string>): Promise<boolean> {
  const value = Promise.resolve(text);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': value.then(t => new Blob([t], { type: 'text/plain' })) })]);
      return true;
    }
  } catch { /* fall through to writeText */ }
  try { await navigator.clipboard.writeText(await value); return true; } catch { return false; }
}
