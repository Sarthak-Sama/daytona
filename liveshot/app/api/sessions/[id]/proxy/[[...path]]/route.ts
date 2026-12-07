export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { ApiError, apiError, getDriver, getSession } from '@/lib/backend';
import { persistStore } from '@/lib/store';
import { proxyShim } from '@/lib/proxy-shim';
import { nextLocalEntryId } from '@/lib/machine/local';
import type { NetworkEntry } from '@/lib/recorder';

type ProxyContext = { params: Promise<{ id: string; path?: string[] }> };
const DROP_REQUEST = new Set(['host', 'accept-encoding', 'connection', 'content-length', 'keep-alive', 'transfer-encoding', 'upgrade']);
const DROP_RESPONSE = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);
const BODY_LIMIT = 8_000;
const clip = (value: string) => value.length <= BODY_LIMIT ? value : `${value.slice(0, BODY_LIMIT)}\n… ${value.length - BODY_LIMIT} more bytes`;

/** Root-relative (not protocol-relative) src/href attributes and CSS urls point back through the proxy. */
const rewriteHtml = (html: string, prefix: string) => html.replace(/(\s(?:src|href)\s*=\s*["']?)\/(?!\/)/gi, `$1${prefix}/`);
const rewriteCss = (css: string, prefix: string) => css.replace(/url\(\s*(['"]?)\/(?!\/)/gi, `url($1${prefix}/`);

async function handle(request: Request, { params }: ProxyContext): Promise<Response> {
  try {
    const { id, path = [] } = await params;
    const session = getSession(id);
    if (session.status !== 'ready' || !session.sandboxId) throw new ApiError(409, 'This copy is not ready.');
    const driver = getDriver();
    const origin = driver.proxyOrigin ? await driver.proxyOrigin(session.sandboxId) : undefined;
    if (!origin) throw new ApiError(404, 'This copy cannot be viewed live.');
    const prefix = `/api/sessions/${id}/proxy`;
    const incoming = new URL(request.url);
    const upstreamPath = `/${path.map(encodeURIComponent).join('/')}`;
    const method = request.method.toUpperCase();
    const headers = new Headers();
    request.headers.forEach((value, key) => { if (!DROP_REQUEST.has(key.toLowerCase())) headers.set(key, value); });
    const body = method === 'GET' || method === 'HEAD' ? undefined : Buffer.from(await request.arrayBuffer());
    const isApi = upstreamPath.startsWith('/api/');
    const started = Date.now();
    let upstream: Response;
    try { upstream = await fetch(`${origin}${upstreamPath}${incoming.search}`, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30_000) }); }
    catch { throw new ApiError(502, 'The app in this copy is not answering.'); }

    const out = new Headers();
    upstream.headers.forEach((value, key) => { if (!DROP_RESPONSE.has(key.toLowerCase())) out.set(key, value); });
    const location = upstream.headers.get('location');
    if (location?.startsWith('/') && !location.startsWith('//')) out.set('location', `${prefix}${location}`);
    const mime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';

    if (isApi) {
      const text = method === 'HEAD' ? '' : await upstream.text();
      const recording = driver.recording?.(session.sandboxId);
      if (recording) {
        const entry: NetworkEntry = {
          id: nextLocalEntryId(), t: started, method, url: `${upstreamPath}${incoming.search}`, resourceType: 'fetch',
          status: upstream.status, statusText: upstream.statusText, ms: Date.now() - started, mime: mime || undefined,
          requestBody: body?.length ? clip(body.toString('utf8')) : undefined,
          responseBody: /json|text/.test(mime) ? clip(text) : undefined,
        };
        recording.network.push(entry);
        if (recording.network.length > 500) recording.network.splice(0, recording.network.length - 500);
      }
      session.lastInputAt = Date.now(); persistStore();
      out.set('cache-control', 'no-store');
      return new Response(method === 'HEAD' ? null : text, { status: upstream.status, statusText: upstream.statusText, headers: out });
    }
    if (mime === 'text/html' && method !== 'HEAD') {
      const meta = driver.capturePageMeta ? await driver.capturePageMeta(session.sandboxId).catch(() => ({ url: '/', checkout: false })) : { url: '/', checkout: false };
      const script = `<script>${proxyShim({ sessionId: id, checkout: meta.checkout })}</script>`;
      let html = rewriteHtml(await upstream.text(), prefix);
      html = /<head(\s[^>]*)?>/i.test(html) ? html.replace(/<head(\s[^>]*)?>/i, match => `${match}${script}`) : `${script}${html}`;
      out.set('cache-control', 'no-store');
      return new Response(html, { status: upstream.status, statusText: upstream.statusText, headers: out });
    }
    if (mime === 'text/css' && method !== 'HEAD') return new Response(rewriteCss(await upstream.text(), prefix), { status: upstream.status, statusText: upstream.statusText, headers: out });
    return new Response(method === 'HEAD' || upstream.status === 204 || upstream.status === 304 ? null : upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  } catch (error) { return apiError(error); }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const HEAD = handle;
