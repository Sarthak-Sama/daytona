import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { spawn, exec as execCommand, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { nanoid } from 'nanoid';
import { config } from '../config';
import type { Capture } from '../types';
import type { BranchPlan, InputEvent, MachineDriver } from './driver';
import { Recorder, emptyRecording, isPlainTextTarget, type ConsoleEntry, type RecordedStep, type Recording } from '../recorder';

type PageMeta = { url: string; checkout: boolean };
/** Full machines carry a browser page; proxy machines are only `node server.js` (viewed through the proxy iframe). */
type LocalMachine = {
  id: string; directory: string; port: number; process: ChildProcess;
  context?: BrowserContext; page?: Page; recorder?: Recorder;
  /** Proxy machines: telemetry + proxied network land here. */
  proxyRecording?: Recording;
  meta: PageMeta;
  /** navigation.currentEntry.index right after restore; going back past it would leave the app. */
  initialIndex?: number;
};
type LocalRuntime = { machines: Map<string, LocalMachine>; browser?: Promise<Browser>; golden?: Promise<{ sandboxId: string }>; queues: Map<string, Promise<unknown>>; seq: number };
const globalLocal = globalThis as typeof globalThis & { __liveshotLocal?: LocalRuntime };
const runtime: LocalRuntime = globalLocal.__liveshotLocal ??= { machines: new Map(), queues: new Map(), seq: 0 };
// Copies are child processes: stop them with the app server so restarts never leave orphaned shops behind.
const reaper = globalThis as typeof globalThis & { __liveshotReaper?: boolean };
if (!reaper.__liveshotReaper) {
  reaper.__liveshotReaper = true;
  const reap = () => { for (const m of runtime.machines.values()) { try { m.process?.kill('SIGKILL'); } catch { /* already gone */ } } };
  process.once('exit', reap);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { reap(); process.exit(0); });
}
runtime.seq ??= 0;
const root = path.join(config.dataDir, 'local');
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const truncate = (value: string) => value.length <= 4000 ? value : `${value.slice(0, 1950)}\n… output truncated …\n${value.slice(-2000)}`;
const origin = (current: LocalMachine) => `http://127.0.0.1:${current.port}`;
function machine(id: string) {
  const value = runtime.machines.get(id);
  if (!value) throw new Error('Local machine is no longer available');
  // Machines created before a hot reload predate the recorder / meta.
  if (value.page) value.recorder ??= new Recorder(value.page);
  else value.proxyRecording ??= emptyRecording();
  value.meta ??= { url: '/', checkout: false };
  return value;
}
function recordingOf(current: LocalMachine): Recording { return current.recorder?.recording ?? (current.proxyRecording ??= emptyRecording()); }
/** Unique ids for entries that do not come from a Playwright Recorder (shim telemetry, proxied network). */
export function nextLocalEntryId() { return 1_000_000_000 + ++runtime.seq; }
async function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
  const previous = runtime.queues.get(id) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(action);
  runtime.queues.set(id, pending);
  try { return await pending; } finally { if (runtime.queues.get(id) === pending) runtime.queues.delete(id); }
}
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { server.close(); reject(new Error('Unable to allocate shop port')); return; }
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}
async function browser() {
  if (!runtime.browser) runtime.browser = chromium.launch({ headless: true }).catch(error => { runtime.browser = undefined; throw error; });
  return runtime.browser;
}
async function stopProcess(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  try { child.kill('SIGTERM'); } catch { return; }
  await Promise.race([new Promise<void>(resolve => child.once('exit', () => resolve())), delay(1500)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}
/** Copy the shop (and a capture's saved state/logs/page) into a fresh machine directory. */
async function prepareDirectory(directory: string, captureRef?: string): Promise<PageMeta> {
  await fs.mkdir(path.dirname(directory), { recursive: true });
  await fs.cp(config.shopDir, directory, { recursive: true, filter: source => !['node_modules', 'data', 'logs', '.git'].includes(path.basename(source)) && path.basename(source) !== 'DEMO_NOTES.md' });
  await fs.symlink(path.join(config.shopDir, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
  if (!captureRef) return { url: '/', checkout: false };
  const saved = path.join(root, 'captures', captureRef);
  await fs.mkdir(path.join(directory, 'data'), { recursive: true });
  await fs.copyFile(path.join(saved, 'state.json'), path.join(directory, 'data', 'state.json'));
  try { await fs.cp(path.join(saved, 'logs'), path.join(directory, 'logs'), { recursive: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  let metadata: { url?: string; checkout?: boolean } = {};
  try { metadata = JSON.parse(await fs.readFile(path.join(saved, 'page.json'), 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  // Only keep the path; the old machine's origin belonged to its private server.
  const target = new URL(metadata.url || '/', 'http://127.0.0.1');
  return { url: `${target.pathname}${target.search}${target.hash}`, checkout: !!metadata.checkout };
}
/** Start `node server.js` with persisted state on the given port and wait until it answers. */
async function startServer(directory: string, port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['server.js'], { cwd: directory, env: { ...process.env, PORT: String(port), PERSIST_STATE: '1' }, stdio: 'ignore' });
  let startupError: Error | undefined;
  child.once('error', error => { startupError = error; });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (startupError || child.exitCode !== null) { await stopProcess(child); throw new Error('Local shop could not start'); }
    try { const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) }); if (response.ok) return child; } catch { /* server starting */ }
    await delay(25);
  }
  await stopProcess(child);
  throw new Error('Local shop startup timed out');
}
async function navigationIndex(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { navigation?: { currentEntry?: { index: number } } }).navigation?.currentEntry?.index ?? -1).catch(() => -1);
}
/** Load the app in the page and restore the captured screen (checkout drawer). */
async function restorePage(page: Page, port: number, meta: PageMeta) {
  await page.goto(`http://127.0.0.1:${port}${meta.url}`, { waitUntil: 'networkidle' });
  await page.getByTestId('bag-button').waitFor();
  if (meta.checkout) await page.getByTestId('bag-button').click();
  await page.evaluate(() => document.fonts.ready);
}
async function createMachine(captureRef?: string): Promise<{ sandboxId: string }> {
  const id = `local-${nanoid(16)}`;
  const directory = path.join(root, id, 'shop');
  let child: ChildProcess | undefined;
  let context: BrowserContext | undefined;
  try {
    const meta = await prepareDirectory(directory, captureRef);
    const port = await freePort();
    child = await startServer(directory, port);
    context = await (await browser()).newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const recorder = new Recorder(page);
    await restorePage(page, port, meta);
    // Restoring the captured screen is setup, not something the user did.
    recorder.reset();
    runtime.machines.set(id, { id, directory, port, process: child, context, page, recorder, meta, initialIndex: await navigationIndex(page) });
    return { sandboxId: id };
  } catch (error) {
    if (context) await context.close().catch(() => undefined);
    if (child) await stopProcess(child);
    await fs.rm(path.dirname(directory), { recursive: true, force: true });
    throw error;
  }
}
/** Backend-only copy: the capture's state served by its own `node server.js`, no browser. */
async function createProxyMachine(captureRef: string): Promise<{ sandboxId: string }> {
  const id = `local-${nanoid(16)}`;
  const directory = path.join(root, id, 'shop');
  try {
    const [meta, port] = await Promise.all([prepareDirectory(directory, captureRef), freePort()]);
    const child = await startServer(directory, port);
    runtime.machines.set(id, { id, directory, port, process: child, proxyRecording: emptyRecording(), meta });
    return { sandboxId: id };
  } catch (error) {
    await fs.rm(path.dirname(directory), { recursive: true, force: true });
    throw error;
  }
}
/** Fork From Any Step: fresh initial state (no saved state/logs), then replay the recorded mutating requests. */
async function createBranchMachine(plan: BranchPlan): Promise<{ sandboxId: string }> {
  const id = `local-${nanoid(16)}`;
  const directory = path.join(root, id, 'shop');
  let child: ChildProcess | undefined;
  try {
    const [, port] = await Promise.all([prepareDirectory(directory), freePort()]);
    child = await startServer(directory, port);
    for (const request of plan.requests) {
      // The bug step itself usually fails (e.g. the 500); the app state after it is what we want.
      try {
        await fetch(`http://127.0.0.1:${port}${request.path}`, {
          method: request.method,
          ...(request.body !== undefined ? { headers: { 'content-type': 'application/json' }, body: request.body } : {}),
          signal: AbortSignal.timeout(10_000),
        }).then(response => response.arrayBuffer());
      } catch { /* keep replaying */ }
    }
    const meta: PageMeta = { url: plan.url || '/', checkout: plan.checkout };
    // capturePageMeta serves `meta`; page.json mirrors what a captured copy would carry.
    await fs.mkdir(path.join(directory, 'data'), { recursive: true });
    await fs.writeFile(path.join(directory, 'data', 'page.json'), JSON.stringify(meta));
    runtime.machines.set(id, { id, directory, port, process: child, proxyRecording: emptyRecording(), meta });
    return { sandboxId: id };
  } catch (error) {
    if (child) await stopProcess(child);
    await fs.rm(path.dirname(directory), { recursive: true, force: true });
    throw error;
  }
}
/** One-shot headless render of a proxy machine at the golden viewport. */
async function renderProxy(current: LocalMachine): Promise<{ png: Buffer; checkout: boolean }> {
  const context = await (await browser()).newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await restorePage(page, current.port, current.meta);
    const checkout = await page.getByTestId('continue-shopping').isVisible().catch(() => false);
    return { png: await page.screenshot({ type: 'png' }), checkout };
  } finally { await context.close().catch(() => undefined); }
}
export function localMachineExists(id: string): boolean {
  const value = runtime.machines.get(id);
  return !!value && value.process.exitCode === null && (!value.page || !value.page.isClosed());
}
export async function ensureLocalGolden(): Promise<{ sandboxId: string }> {
  if (runtime.golden) {
    const value = await runtime.golden;
    if (localMachineExists(value.sandboxId)) return value;
    runtime.golden = undefined;
  }
  runtime.golden ??= createMachine().catch(error => { runtime.golden = undefined; throw error; });
  return runtime.golden;
}
const keyNames: Record<string, string> = { enter: 'Enter', backspace: 'Backspace', tab: 'Tab', escape: 'Escape', delete: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', space: 'Space', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', ctrl: 'Control', control: 'Control', alt: 'Alt', shift: 'Shift', meta: 'Meta', cmd: 'Meta' };
const keyName = (value: string) => keyNames[value.toLowerCase()] || value;
const coordinate = (value: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(value)));
function requirePage(current: LocalMachine) {
  if (!current.page || !current.recorder) throw new Error('This copy runs without a browser; view it through the proxy.');
  return { page: current.page, recorder: current.recorder };
}
async function performInput(current: LocalMachine, event: InputEvent) {
  const { page, recorder } = requirePage(current);
  // Never navigate back past the restored screen (to about:blank or out of the app).
  if (event.type === 'nav' && event.action === 'back') {
    const index = await navigationIndex(page);
    if (index >= 0 ? index <= (current.initialIndex ?? 0) : !(await page.evaluate(() => history.length > 2).catch(() => false))) return;
  }
  await recorder.beforeInput(event);
  if (event.type === 'click') await page.mouse.click(coordinate(event.x, 1024), coordinate(event.y, 768), { button: event.button || 'left', clickCount: event.double ? 2 : 1 });
  else if (event.type === 'type') await page.keyboard.type(event.text);
  else if (event.type === 'nav') { const options = { waitUntil: 'load' as const, timeout: 10_000 }; if (event.action === 'back') await page.goBack(options); else if (event.action === 'forward') await page.goForward(options); else await page.reload(options); }
  else if (event.type === 'key') await page.keyboard.press([...(event.modifiers || []).map(keyName), keyName(event.key)].join('+'));
  else { await page.mouse.move(coordinate(event.x, 1024), coordinate(event.y, 768)); await page.mouse.wheel(0, (event.direction === 'up' ? -1 : 1) * (event.amount ?? 3) * 100); }
}
export const localDriver: MachineDriver = {
  mode: 'local',
  async capture(id, captureId) {
    return serial(id, async () => {
      if (!/^[A-Za-z0-9_-]+$/.test(captureId)) throw new Error('Invalid capture token');
      const current = machine(id);
      const destination = path.join(root, 'captures', captureId);
      await fs.mkdir(destination, { recursive: true });
      let state: string;
      try { state = await fs.readFile(path.join(current.directory, 'data', 'state.json'), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = JSON.stringify(await (await fetch(`http://127.0.0.1:${current.port}/api/debug/state`)).json()); }
      await fs.writeFile(path.join(destination, 'state.json'), state);
      try { await fs.cp(path.join(current.directory, 'logs'), path.join(destination, 'logs'), { recursive: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const meta = current.page
        ? { url: current.page.url(), checkout: await current.page.getByTestId('continue-shopping').isVisible() }
        : { url: `${origin(current)}${current.meta.url}`, checkout: current.meta.checkout };
      await fs.writeFile(path.join(destination, 'page.json'), JSON.stringify(meta));
      return { sourceRef: captureId };
    });
  },
  async spawn(capture: Capture) { return createMachine(capture.sourceRef); },
  async spawnProxy(capture: Capture) { return createProxyMachine(capture.sourceRef); },
  async spawnProxyAt(_capture: Capture, _name: string, plan: BranchPlan) { return createBranchMachine(plan); },
  async screenshot(id) {
    return serial(id, async () => {
      const current = machine(id);
      if (!current.page || !current.recorder) {
        const { png, checkout } = await renderProxy(current);
        current.meta.checkout = checkout;
        return { base64: png.toString('base64'), mime: 'image/png' };
      }
      const png = await current.page.screenshot({ type: 'png' }); current.recorder.frame(png); return { base64: png.toString('base64'), mime: 'image/png' };
    });
  },
  recording(id) { return runtime.machines.has(id) ? recordingOf(machine(id)) : undefined; },
  async proxyOrigin(id) { const current = runtime.machines.get(id); return current && current.process.exitCode === null ? origin(current) : undefined; },
  async capturePageMeta(id) { const current = runtime.machines.get(id); return current?.meta ? { ...current.meta } : { url: '/', checkout: false }; },
  appendTelemetry(id, event) {
    const current = runtime.machines.get(id); if (!current) return;
    const recording = recordingOf(machine(id));
    const t = typeof event.t === 'number' && Math.abs(event.t - Date.now()) < 60_000 ? event.t : Date.now();
    const push = <T>(list: T[], value: T) => { list.push(value); if (list.length > 500) list.splice(0, list.length - 500); };
    if (event.type === 'console') {
      push(recording.console, { id: nextLocalEntryId(), t, level: event.level, text: event.text.slice(0, 4000), ...(event.stack ? { stack: event.stack.slice(0, 4000) } : {}) } satisfies ConsoleEntry);
      return;
    }
    if (isPlainTextTarget(event.target)) return;
    // Track which screen a proxy viewer is on so a recursive capture restores it.
    if (!current.page) {
      const testId = event.target.testId;
      if (testId === 'bag-button') current.meta.checkout = true;
      else if (testId && ['logo', 'continue-shopping', 'empty-shop', 'confirmed-shop'].includes(testId)) current.meta.checkout = false;
    }
    const n = (recording.steps.at(-1)?.n ?? 0) + 1;
    push(recording.steps, { n, t, url: current.meta.url, action: 'click', x: event.x, y: event.y, target: event.target } satisfies RecordedStep);
  },
  async restartApp(id) {
    return serial(id, async () => {
      const current = machine(id);
      const checkout = current.page ? await current.page.getByTestId('continue-shopping').isVisible().catch(() => false) : current.meta.checkout;
      await stopProcess(current.process);
      current.process = await startServer(current.directory, current.port);
      if (current.page) {
        await current.page.reload({ waitUntil: 'networkidle' });
        await current.page.getByTestId('bag-button').waitFor();
        if (checkout) await current.page.getByTestId('bag-button').click();
        await current.page.evaluate(() => document.fonts.ready);
      }
    });
  },
  stepThumb(id, n) { return runtime.machines.get(id)?.recorder?.thumbs.get(n); },
  async resetRecording(id) {
    return serial(id, async () => {
      const current = machine(id);
      await fetch(`http://127.0.0.1:${current.port}/api/debug/reset`, { method: 'POST' });
      if (!current.page || !current.recorder) { current.proxyRecording = emptyRecording(); current.meta = { url: '/', checkout: false }; return; }
      await current.page.goto(`http://127.0.0.1:${current.port}/`, { waitUntil: 'networkidle' });
      await current.page.getByTestId('bag-button').waitFor();
      current.initialIndex = await navigationIndex(current.page);
      current.recorder.reset();
      current.recorder.frame(await current.page.screenshot({ type: 'png' }));
    });
  },
  async input(id, event) { return serial(id, () => performInput(machine(id), event)); },
  async exec(id, command, opts) {
    return serial(id, async () => {
      const current = machine(id);
      const localCommand = command.replace(/localhost:3000\b/g, `localhost:${current.port}`).replace(/127\.0\.0\.1:3000\b/g, `127.0.0.1:${current.port}`).replace(/~\/shop\b/g, quote(current.directory));
      return new Promise<{ exitCode: number; output: string }>(resolve => {
        execCommand(localCommand, { cwd: current.directory, env: { ...process.env, PORT: String(current.port) }, timeout: Math.min(opts?.timeoutSec ?? 20, 180) * 1000, maxBuffer: 2 * 1024 * 1024, shell: '/bin/bash' }, (error, stdout, stderr) => {
          const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
          resolve({ exitCode: code, output: truncate(`${stdout}${stderr}${error?.killed ? '\nCommand timed out.' : ''}`) });
        });
      });
    });
  },
  async destroy(id) {
    return serial(id, async () => {
      const current = runtime.machines.get(id);
      if (!current) return;
      runtime.machines.delete(id);
      await current.context?.close().catch(() => undefined);
      await stopProcess(current.process);
      await fs.rm(path.dirname(current.directory), { recursive: true, force: true });
    });
  },
};
