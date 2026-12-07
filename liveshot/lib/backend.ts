import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from './config';
import { store, persistStore } from './store';
import { kickFrames } from './frames';
import { getDriver, getGoldenMachine } from './machine';
import { DX_PREFIX } from './machine/daytona-exec';
import type { Capture, Session } from './types';
import type { Recording } from './recorder';
import type { BranchPlan, InputEvent } from './machine/driver';
import { stepOf } from './steps';
export { getDriver };

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
interface RuntimeState { chains: Map<string, Promise<unknown>>; active: Map<string, number>; golden?: Promise<Session>; quota: Promise<unknown>; jobs: Map<string, Promise<void>>; validated: Set<string>; }
const globalRuntime = globalThis as typeof globalThis & { __liveshotBackend?: RuntimeState };
const runtime: RuntimeState = globalRuntime.__liveshotBackend ??= { chains: new Map(), active: new Map(), quota: Promise.resolve(), jobs: new Map(), validated: new Set() };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export function redactText(value: string): string {
  let text = value;
  for (const secret of [config.daytonaApiKey, config.llmApiKey, config.daytonaOrganizationId, ...Object.entries(process.env).filter(([name, value]) => /(?:API_KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL)/i.test(name) && (value?.length || 0) >= 6).map(([, value]) => value!)]) if (secret) text = text.split(secret).join('[redacted]');
  for (const session of store.sessions.values()) if (session.sandboxId) text = text.split(session.sandboxId).join('[machine]');
  for (const capture of store.captures.values()) if (capture.sourceRef && capture.sourceRef !== capture.id) text = text.split(capture.sourceRef).join('[capture]');
  text = text.replace(/(?:file:\/\/)?\/(?:Users|home|tmp|private|var|opt|workspace)\/[^\s"'<>:)\\]*/g, '[local path]');
  text = text.split(process.cwd()).join('[app]').split(config.shopDir).join('[shop]').split(config.dataDir).join('[data]');
  return text.replace(/\/(?:Users|home|tmp|private|var|opt|workspace)\/[^\s"'<>:)]*/g, '[local path]');
}
export function publicValue<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map(publicValue) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !['sandboxId', 'sourceRef', 'stillPath'].includes(key)).map(([key, entry]) => [key, publicValue(entry)])) as T;
  return value;
}
export function apiError(error: unknown): Response {
  if (!(error instanceof ApiError)) console.error('LIVESHOT API operation failed:', error);
  return Response.json({ error: error instanceof ApiError ? redactText(error.message) : 'The machine operation failed. Please retry.' }, { status: error instanceof ApiError ? error.status : 500 });
}
export async function withMachine<T>(sandboxId: string, fn: () => Promise<T>): Promise<T> {
  const previous = runtime.chains.get(sandboxId) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    runtime.active.set(sandboxId, (runtime.active.get(sandboxId) || 0) + 1);
    try { return await fn(); } finally { runtime.active.set(sandboxId, (runtime.active.get(sandboxId) || 1) - 1); }
  });
  runtime.chains.set(sandboxId, current);
  try { return await current; } finally { if (runtime.chains.get(sandboxId) === current) runtime.chains.delete(sandboxId); }
}
export function getCapture(id: string): Capture {
  const capture = store.captures.get(id);
  if (!capture) throw new ApiError(404, 'Capture not found.');
  return capture;
}
export function getSession(id: string): Session {
  const session = store.sessions.get(id);
  if (!session) throw new ApiError(404, 'Session not found.');
  return session;
}
async function validSession(session: Session): Promise<boolean> {
  if (session.status !== 'ready' || !session.sandboxId) return false;
  if (runtime.validated.has(session.id)) return true;
  const driver = getDriver();
  // Proxy copies have no browser: probe the app server directly instead of rendering a page.
  if (session.transport === 'proxy' && driver.proxyOrigin) {
    try {
      const origin = await driver.proxyOrigin(session.sandboxId);
      if (!origin || !(await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2000) })).ok) throw new Error('down');
      runtime.validated.add(session.id); return true;
    } catch { session.status = 'closed'; persistStore(); return false; }
  }
  try { await withMachine(session.sandboxId, () => getDriver().screenshot(session.sandboxId)); runtime.validated.add(session.id); return true; }
  catch { session.status = 'closed'; persistStore(); return false; }
}
export async function inspectSession(id: string): Promise<Session> {
  const session = getSession(id);
  if (session.status === 'ready') await validSession(session);
  return session;
}
export async function getGoldenSession(): Promise<Session> {
  if (runtime.golden) return runtime.golden;
  runtime.golden = (async () => {
    const existing = [...store.sessions.values()].find(s => s.kind === 'tester' && s.status === 'ready');
    if (existing && await validSession(existing)) return existing;
    const sandboxId = await getGoldenMachine();
    const session: Session = { id: nanoid(16), captureId: null, kind: 'tester', label: 'Tester', sandboxId, status: 'ready', createdAt: Date.now(), lastInputAt: Date.now() };
    store.sessions.set(session.id, session); runtime.validated.add(session.id); persistStore(); return session;
  })();
  try { return await runtime.golden; } catch (error) { runtime.golden = undefined; throw error; }
}
function investigationRunning(sessionId: string) { return [...store.investigations.values()].some(i => i.sessionId === sessionId && (i.status === 'starting' || i.status === 'running')); }
/** A verified Patch & Prove copy stays alive as the proof; never evict or idle-close it. */
export function isVerifiedFixSession(sessionId: string) { return [...store.investigations.values()].some(i => i.fixVerification?.status === 'verified' && i.fixVerification.fixedSessionId === sessionId); }
export async function closeSession(id: string): Promise<void> {
  const session = getSession(id);
  if (session.kind === 'tester') throw new ApiError(409, 'The tester machine cannot be deleted here.');
  if (investigationRunning(id)) throw new ApiError(409, 'This copy has an investigation running.');
  session.status = 'closed';
  for (const [captureId, sessionId] of store.prewarmed) if (sessionId === id) store.prewarmed.delete(captureId);
  persistStore();
  if (session.sandboxId) await withMachine(session.sandboxId, () => getDriver().destroy(session.sandboxId));
}
async function quotaSlot(prewarm: boolean, proxy: boolean) {
  // Proxy copies are a bare `node server.js` (no browser), so they get their own, larger budget.
  const limit = proxy ? config.maxLiveSessions * 4 : config.maxLiveSessions;
  const live = [...store.sessions.values()].filter(s => s.kind !== 'tester' && (s.status === 'ready' || s.status === 'starting') && (s.transport === 'proxy') === proxy && !isVerifiedFixSession(s.id));
  if (live.length < limit) return;
  if (prewarm) throw new ApiError(409, 'No room for a prewarmed copy.');
  const evict = live.filter(s => s.status === 'ready' && !investigationRunning(s.id) && !runtime.chains.has(s.sandboxId)).sort((a, b) => a.lastInputAt - b.lastInputAt)[0];
  if (!evict) throw new ApiError(409, 'All copies are busy. Try again when a copy is idle.');
  await closeSession(evict.id);
}
async function reserveSession(captureId: string, kind: 'human' | 'ai', label?: string, prewarm = false, branch?: { atStep: number; plan: BranchPlan }): Promise<Session> {
  const capture = getCapture(captureId);
  let session!: Session;
  const driver = getDriver();
  // Human viewers in local mode get a browserless copy viewed natively through the proxy iframe.
  const proxy = kind === 'human' && !!driver.spawnProxy;
  const reservation = runtime.quota.catch(() => {}).then(async () => {
    await quotaSlot(prewarm, proxy);
    const count = [...store.sessions.values()].filter(s => s.captureId === captureId && s.kind === 'human').length;
    session = { id: nanoid(16), captureId, kind, label: label || (kind === 'ai' ? 'AI Detective' : count ? `Copy ${count + 1}` : 'You'), sandboxId: '', status: 'starting', createdAt: Date.now(), lastInputAt: Date.now(), transport: proxy ? 'proxy' : 'pixels', ...(branch ? { atStep: branch.atStep } : {}) };
    store.sessions.set(session.id, session); if (prewarm) store.prewarmed.set(captureId, session.id); persistStore();
    const job = (async () => {
      try {
        const name = `ls-${kind}-${session.id}`;
        const result = await withMachine(capture.sourceRef, () => branch ? driver.spawnProxyAt!(capture, name, branch.plan) : proxy ? driver.spawnProxy!(capture, name) : driver.spawn(capture, name));
        session.sandboxId = result.sandboxId;
        if (session.status === 'closed') await getDriver().destroy(result.sandboxId);
        else { session.status = 'ready'; runtime.validated.add(session.id); }
      } catch { session.status = 'error'; session.error = 'Could not wake this copy. Please retry.'; }
      finally { runtime.jobs.delete(session.id); persistStore(); }
    })();
    runtime.jobs.set(session.id, job);
  });
  runtime.quota = reservation;
  await reservation;
  return session;
}
/** The mutating API calls and drawer state that rebuild the app as it was right after step `atStep`. */
function branchPlan(recording: Recording, atStep: number): BranchPlan {
  const apiPath = (url: string) => { try { const u = new URL(url, 'http://local'); return `${u.pathname}${u.search}`; } catch { return ''; } };
  const requests = recording.network
    .filter(n => n.method.toUpperCase() !== 'GET' && n.resourceType !== 'document')
    .map(n => ({ n, path: apiPath(n.url) }))
    .filter(({ n, path }) => path.startsWith('/api/') && !path.startsWith('/api/debug/') && stepOf(n.t, recording.steps) <= atStep)
    .sort((a, b) => a.n.t - b.n.t || a.n.id - b.n.id)
    .map(({ n, path }) => ({ method: n.method.toUpperCase(), path, ...(n.requestBody !== undefined ? { body: n.requestBody } : {}) }));
  let checkout = false;
  for (const step of recording.steps) {
    if (step.n > atStep) break;
    const testId = step.target?.testId;
    if (testId === 'bag-button') checkout = true;
    else if (testId && (['continue-shopping', 'logo', 'empty-shop'].includes(testId) || /confirmed|close/.test(testId))) checkout = false;
  }
  return { requests, checkout };
}
export async function createSession(captureId: string, kind: 'human' | 'ai', label?: string, options: { atStep?: number } = {}): Promise<Session> {
  getCapture(captureId);
  let branch: { atStep: number; plan: BranchPlan } | undefined;
  if (kind === 'human' && options.atStep !== undefined) {
    const driver = getDriver();
    if (!driver.spawnProxyAt) throw new ApiError(409, 'Branching needs local mode.');
    const { captureRecording } = await import('./recording');
    const recording = await captureRecording(captureId);
    if (!recording.available) throw new ApiError(400, 'This capture has no recorded steps to branch from.');
    const last = recording.steps.at(-1)?.n ?? 0;
    if (options.atStep < last) branch = { atStep: options.atStep, plan: branchPlan(recording, options.atStep) };
  }
  const id = kind === 'human' && !branch ? store.prewarmed.get(captureId) : undefined;
  if (id) {
    store.prewarmed.delete(captureId);
    const session = store.sessions.get(id);
    if (session && (session.status === 'ready' || session.status === 'starting')) { session.lastInputAt = Date.now(); if (label) session.label = label; persistStore(); void prewarmCapture(captureId); return session; }
  }
  return reserveSession(captureId, kind, label, false, branch);
}
export async function prewarmCapture(captureId: string) {
  if (!config.prewarm || store.prewarmed.has(captureId)) return;
  try { await reserveSession(captureId, 'human', undefined, true); } catch { /* Prewarming is opportunistic and never evicts a viewer. */ }
}
export async function waitForSession(id: string): Promise<Session> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const session = getSession(id);
    if (session.status === 'ready') return session;
    if (session.status !== 'starting') throw new ApiError(409, session.error || 'This copy is closed.');
    await sleep(200);
  }
  throw new ApiError(504, 'The copy took too long to start.');
}
function requireReady(id: string) { const session = getSession(id); if (session.status !== 'ready') throw new ApiError(409, 'This copy is not ready.'); return session; }
export async function sessionFrame(id: string) {
  const session = requireReady(id);
  // Read-only: do not queue behind inputs. Stamp the frame when the screenshot starts so a slow poll never overwrites a newer input frame.
  const ts = Date.now(); const frame = await getDriver().screenshot(session.sandboxId); return { image: frame.base64, mime: frame.mime, ts };
}
export async function sessionInput(id: string, event: InputEvent, streamed = false) {
  const session = requireReady(id);
  return withMachine(session.sandboxId, async () => {
    if (session.status !== 'ready') throw new ApiError(409, 'This copy is closed.');
    if (session.kind === 'tester' && store.locked) throw new ApiError(423, 'Captured: this machine is frozen.');
    session.lastInputAt = Date.now(); persistStore();
    // Streaming viewers get the result from the live frame hub: sample while the input is in flight and again when it lands.
    kickFrames(id);
    await getDriver().input(session.sandboxId, event);
    kickFrames(id);
    if (streamed) return { ts: Date.now() };
    await sleep(120);
    const ts = Date.now(); const frame = await getDriver().screenshot(session.sandboxId); return { image: frame.base64, mime: frame.mime, ts };
  });
}
function dimensions(buffer: Buffer, mime: string): { width: number; height: number } {
  if (mime === 'image/png') return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (mime === 'image/jpeg') {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1]; const length = buffer.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      offset += length + 2;
    }
  }
  if (mime === 'image/svg+xml') { const s = buffer.toString(); return { width: Number(s.match(/width="(\d+)"/)?.[1]) || 1024, height: Number(s.match(/height="(\d+)"/)?.[1]) || 768 }; }
  throw new Error('Unsupported screenshot dimensions.');
}
/** Freeze a live machine into a new capture: still, state, logs, page meta and recording. */
async function captureFrom(source: Session, note?: string): Promise<Capture> {
  const capture = await withMachine(source.sandboxId, async () => {
    const driver = getDriver(); const id = nanoid(10);
    // Proxy copies render a one-shot headless page of their origin at the golden viewport.
    const frame = await driver.screenshot(source.sandboxId); const bytes = Buffer.from(frame.base64, 'base64');
    const size = dimensions(bytes, frame.mime);
    const suffix = frame.mime === 'image/png' ? 'png' : frame.mime === 'image/svg+xml' ? 'svg' : 'jpg';
    const stillPath = path.join(config.dataDir, 'captures', `${id}.${suffix}`);
    await fs.mkdir(path.dirname(stillPath), { recursive: true }); await fs.writeFile(stillPath, bytes);
    const logs = await driver.exec(source.sandboxId, 'tail -n 200 logs/app.log', { timeoutSec: 10 });
    const state = await driver.exec(source.sandboxId, `curl -fsS localhost:${driver.mode === 'local' ? '$PORT' : '3000'}/api/debug/state`, { timeoutSec: 10 });
    let debugState: unknown; try { debugState = JSON.parse(state.output); } catch { throw new Error('Could not read captured state.'); }
    const directGolden = source.kind === 'tester' && config.forkSource === 'golden' && driver.mode === 'fork';
    const sourceRef = directGolden ? source.sandboxId : (await driver.capture(source.sandboxId, id)).sourceRef;
    if (directGolden) store.locked = true;
    await import('./recording').then(m => m.saveCaptureRecording(source.sandboxId, id));
    const result: Capture = { id, createdAt: Date.now(), mode: driver.mode, stillPath, ...size, sourceRef, logsTail: logs.exitCode === 0 ? logs.output : '', debugState, ...(note ? { note } : {}) };
    store.captures.set(id, result); persistStore(); return result;
  });
  void prewarmCapture(capture.id);
  // Fire-and-forget: the diagnosis should arrive with the screenshot, but must never fail or delay the capture response.
  void import('./agent/detective').then(m => m.startInvestigation(capture.id)).catch(error => console.error('[liveshot] auto-investigation failed:', error instanceof Error ? error.message : 'unknown error'));
  return capture;
}
export async function captureGolden(note?: string): Promise<Capture> {
  return captureFrom(await getGoldenSession(), note);
}
/** Recursive Snap: capture any ready viewer (or AI) copy as a new shareable capture. */
export async function captureSession(sessionId: string, note?: string): Promise<Capture> {
  const session = getSession(sessionId);
  if (session.kind === 'tester') return captureGolden(note);
  if (session.status !== 'ready' || !session.sandboxId) throw new ApiError(409, 'This copy is not ready.');
  if (session.sandboxId.startsWith(DX_PREFIX)) throw new ApiError(409, 'This copy cannot be captured.');
  session.lastInputAt = Date.now(); persistStore();
  return captureFrom(session, note);
}
export function updateCaptureNote(id: string, note: string) {
  const capture = getCapture(id);
  if (note) capture.note = note; else delete capture.note;
  persistStore();
  return captureMetadata(id);
}
export function captureMetadata(id: string) {
  const capture = getCapture(id);
  const sessions = [...store.sessions.values()].filter(s => s.captureId === id && ![...store.prewarmed.values()].includes(s.id)).map(s => ({ label: s.label, kind: s.kind, status: s.status }));
  const investigation = [...store.investigations.values()].filter(i => i.captureId === id).at(-1);
  return publicValue({ id: capture.id, createdAt: capture.createdAt, mode: capture.mode, width: capture.width, height: capture.height, note: capture.note, logsTail: capture.logsTail, debugState: capture.debugState, sessions, investigationId: investigation?.id });
}
