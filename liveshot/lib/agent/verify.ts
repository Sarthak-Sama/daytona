// Patch & Prove integrity checks. None of this asks the model anything: the verdict comes from
// (1) a diff guard that refuses patches which loosen validation, (2) replaying the request that
// actually failed in the recording, and (3) semantic invariants recomputed from the app's own
// catalog and coupon rule. A request that merely returns 2xx is not enough to be "verified".
import type { NetworkEntry } from '../recorder';
import { isFailure } from '../steps';

type Exec = (command: string, timeoutSec?: number) => Promise<{ exitCode: number; output: string }>;
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const yen = (n: unknown) => typeof n === 'number' ? `¥${n.toLocaleString('en-US')}` : '?';

// ---------------------------------------------------------------------------------------------
// Pristine snapshot of the app source (taken before the model may edit anything).
const SOURCE_EXCLUDES = ['node_modules', 'dist', 'data', 'logs', 'public', '.git', 'DEMO_NOTES.md'];
export const pristineDir = (id: string) => `"\${TMPDIR:-/tmp}/liveshot-orig-${id}"`;
export const pristineState = (id: string) => `"\${TMPDIR:-/tmp}/liveshot-orig-${id}.state.json"`;
export const snapshotCommand = (id: string) => `D=${pristineDir(id)}; S=${pristineState(id)}; rm -rf "$D" "$S" && mkdir -p "$D" && tar -cf - ${SOURCE_EXCLUDES.map(x => `--exclude='./${x}'`).join(' ')} . | tar -xf - -C "$D" && { [ -f data/state.json ] && cp data/state.json "$S" || true; } && echo snapshot-ok`;
export const restorePristineStateCommand = (id: string) => `S=${pristineState(id)}; if [ -f "$S" ]; then mkdir -p data && cp "$S" data/state.json && echo state-restored; else echo no-pristine-state; fi`;
export const diffCommand = (id: string) => `D=${pristineDir(id)}; [ -d "$D" ] || { echo 'NO_SNAPSHOT'; exit 2; }; diff -ruN ${SOURCE_EXCLUDES.map(x => `-x '${x}'`).join(' ')} "$D" . | sed -e "s#$D/#a/#g" -e 's#^+++ \\./#+++ b/#' -e 's# \\./# b/#'; exit 0`;
const SAFE_FILE = /^(?!.*\.\.)[\w\-./]+$/;
/** Put files back exactly as they were in the pristine snapshot (deleting ones the patch created). */
export const revertCommand = (id: string, files: string[]) => `D=${pristineDir(id)}; ${files.filter(f => SAFE_FILE.test(f)).map(f => `if [ -f "$D/${f}" ]; then cp "$D/${f}" ${shq(f)}; else rm -f ${shq(f)}; fi`).join('; ')}; echo reverted`;

// ---------------------------------------------------------------------------------------------
// Which request to replay: the one that failed in the tester's recording.
export type Replay = { method: string; path: string; body: string; source: 'recording' | 'default'; errorRef?: string };
export const DEFAULT_REPLAY: Replay = { method: 'POST', path: '/api/checkout', body: '{}', source: 'default' };
const SAFE_PATH = /^\/[\w\-./~%=&?,:]*$/;
export function apiPath(url: string): string | undefined {
  let path: string;
  try { const u = new URL(url, 'http://local'); path = `${u.pathname}${u.search}`; } catch { return undefined; }
  const proxied = /\/api\/sessions\/[^/]+\/proxy(\/.*)$/.exec(path); if (proxied) path = proxied[1];
  return SAFE_PATH.test(path) ? path : undefined;
}
export function errorRefOf(body?: string): string | undefined {
  if (!body) return undefined;
  try { const ref = JSON.parse(body)?.error?.ref; if (typeof ref === 'string' && ref.length < 40) return ref; } catch { /* not JSON */ }
  return /\b[A-Z]{2,}-\d{3,}\b/.exec(body)?.[0];
}
export function pickReplay(network?: NetworkEntry[]): Replay {
  const failing = (network || []).filter(e => /^(POST|PUT|PATCH|DELETE)$/i.test(e.method) && isFailure(e) && !(apiPath(e.url) || '').startsWith('/api/debug'));
  // Prefer a server error or dropped request: a 4xx on a mistyped coupon is the app correctly refusing input.
  const entry = failing.find(e => !!e.failure || (e.status ?? 0) >= 500) || failing[0];
  const path = entry && apiPath(entry.url);
  if (!entry || !path?.startsWith('/')) return DEFAULT_REPLAY;
  const method = entry.method.toUpperCase();
  return { method, path, body: entry.requestBody ?? (method === 'DELETE' ? '' : '{}'), source: 'recording', errorRef: errorRefOf(entry.responseBody) };
}
export const replayCommand = (r: Replay) => `curl -sS -X ${r.method} -H 'Content-Type: application/json' ${r.body ? `--data-binary ${shq(r.body)} ` : ''}-w '\\nHTTP %{http_code}\\n' "localhost:\${PORT:-3000}"${shq(r.path)}`;
export const STATE_PROBE = `curl -sS "localhost:\${PORT:-3000}/api/state"`;

// ---------------------------------------------------------------------------------------------
// Facts discovered from the pristine source: what counts as validation, and the coupon rule.
export type ProtectedFn = { file: string; name: string; start: number; end: number };
export type DiscountRule = { rate: number; round: 'round' | 'floor' | 'ceil' | 'none'; where: string };
export type AppFacts = { symbols: string[]; functions: ProtectedFn[]; refs: string[]; handler?: { file: string; start: number; end: number }; discountRule?: DiscountRule };
const VALIDATION_NAME = /^(validate|assert|verify|ensure|check|guard|authori[sz]e)/i;
const ERROR_HELPER = /^(error|fail|reject|deny|forbid)\w*$/i;
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'await', 'true', 'false', 'null', 'undefined', 'this']);

/** Index just past the bracket that closes the one at `open`, skipping strings and comments. */
function matchBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return text.length; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2) + 1; if (i <= 0) return text.length; continue; }
    if (c === '"' || c === "'" || c === '`') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if ((c === '}' || c === ')' || c === ']') && --depth === 0) return i + 1;
  }
  return text.length;
}
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
type Fn = ProtectedFn & { body: string };
function functionsIn(file: string, text: string): Fn[] {
  const out: Fn[] = [];
  const add = (name: string, at: number, bodyStart: number) => {
    let end: number;
    if (text[bodyStart] === '{') end = matchBracket(text, bodyStart);
    else { end = text.indexOf('\n', bodyStart); if (end < 0) end = text.length; } // expression-bodied arrow
    out.push({ file, name, start: lineAt(text, at), end: lineAt(text, Math.max(at, end - 1)), body: text.slice(bodyStart, end) });
  };
  for (const m of text.matchAll(/(?:^|[^\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    const paren = m.index! + m[0].length - 1; const close = matchBracket(text, paren);
    const brace = text.indexOf('{', close); if (brace >= 0) add(m[1], m.index!, brace);
  }
  for (const m of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/g)) add(m[1], m.index!, m.index! + m[0].length);
  return out;
}
export function discoverFacts(files: Record<string, string>, replay: Replay): AppFacts {
  const all = Object.entries(files).flatMap(([file, text]) => functionsIn(file, text));
  const symbols = new Set<string>(), refs = new Set<string>();
  if (replay.errorRef) refs.add(replay.errorRef);
  const isProtected = (fn: Fn, calledFromHandler: boolean) => VALIDATION_NAME.test(fn.name) || ERROR_HELPER.test(fn.name) || (calledFromHandler && /\bthrow\b/.test(fn.body));
  const protectedFns = new Map<string, Fn>();
  for (const fn of all) if (VALIDATION_NAME.test(fn.name) || ERROR_HELPER.test(fn.name)) { protectedFns.set(`${fn.file}:${fn.name}`, fn); if (VALIDATION_NAME.test(fn.name)) symbols.add(fn.name); }
  // The failing route's handler: functions it calls that throw are its checks; the values passed to them are protected.
  let handler: AppFacts['handler'];
  const route = replay.path.split('?')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const routeRe = new RegExp(`\\.(?:${replay.method.toLowerCase()}|all)\\s*\\(\\s*(['"\`])${route}\\1`);
  for (const [file, text] of Object.entries(files)) {
    const m = routeRe.exec(text); if (!m) continue;
    const open = text.indexOf('(', m.index); const end = matchBracket(text, open); const body = text.slice(open, end);
    handler = { file, start: lineAt(text, m.index), end: lineAt(text, end - 1) };
    for (const ref of body.matchAll(/['"`]([A-Z]{2,}-\d{3,})['"`]/g)) refs.add(ref[1]);
    for (const fn of all) {
      if (fn.file === file && fn.start >= handler.start && fn.end <= handler.end) continue; // defined inside the handler
      const calls = [...body.matchAll(new RegExp(`(?<![\\w$.])${fn.name.replace(/\$/g, '\\$')}\\s*\\(`, 'g'))];
      if (!calls.length || !isProtected(fn, true)) continue;
      protectedFns.set(`${fn.file}:${fn.name}`, fn);
      if (ERROR_HELPER.test(fn.name)) continue; // error(res, ...) is everywhere; its body is protected, not every call
      symbols.add(fn.name);
      for (const call of calls) {
        const open2 = call.index! + call[0].length - 1;
        for (const arg of body.slice(open2 + 1, matchBracket(body, open2) - 1).split(',').map(a => a.trim()))
          if (/^[A-Za-z_$][\w$]*$/.test(arg) && !KEYWORDS.has(arg) && arg.length > 2) symbols.add(arg);
      }
    }
    break;
  }
  // Coupon / discount rule as the app itself computes it, e.g. Math.round(session.subtotal * 0.1).
  const rules = new Map<string, DiscountRule>();
  for (const [file, text] of Object.entries(files)) {
    for (const m of text.matchAll(/Math\.(round|floor|ceil)\(\s*[\w$.?]*subtotal\s*\*\s*(\d*\.?\d+)\s*\)/gi)) rules.set(`${m[1]}:${m[2]}`, { rate: Number(m[2]), round: m[1].toLowerCase() as DiscountRule['round'], where: file });
    for (const m of text.matchAll(/[\w$.?]*subtotal\s*\*\s*(\d+(?:\.\d+)?)\s*\/\s*100\b/gi)) rules.set(`none:${Number(m[1]) / 100}`, { rate: Number(m[1]) / 100, round: 'none', where: file });
  }
  const distinct = [...rules.values()].filter(r => r.rate > 0 && r.rate < 1);
  return { symbols: [...symbols], refs: [...refs], handler, functions: [...protectedFns.values()].map(({ body: _body, ...fn }) => fn), discountRule: distinct.length === 1 ? distinct[0] : undefined };
}

/** Read the pristine source out of the machine. Exec output is capped (~4 KB), so it travels gzipped in chunks. */
const DUMP_SCRIPT = `const fs=require("fs"),path=require("path"),zlib=require("zlib");const root=process.argv[1],out={};let total=0;const skip=new Set(["node_modules","dist","data","logs","public",".git","coverage","build"]);(function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory()){if(!skip.has(e.name))walk(p);continue}if(!/\\.[cm]?[jt]s$/.test(e.name)||/\\.d\\.ts$|\\.config\\.|\\.min\\./.test(e.name))continue;const size=fs.statSync(p).size;if(size>200000||total+size>600000)continue;total+=size;out[path.relative(root,p)]=fs.readFileSync(p,"utf8")}})(root);fs.writeFileSync(process.argv[2],zlib.gzipSync(JSON.stringify(out)).toString("base64"));console.log("LEN "+fs.statSync(process.argv[2]).size)`;
export async function readPristineSource(exec: Exec, id: string): Promise<Record<string, string>> {
  const files = await readPristineFiles(exec, id).catch(() => ({} as Record<string, string>));
  if (Object.keys(files).length) return files;
  // Fallback: just the pricing lines, enough to recover the coupon rule.
  const grep = await exec(`grep -rhE 'Math\\.(round|floor|ceil)\\(|subtotal *\\*' --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.ts' --exclude-dir=node_modules --exclude-dir=dist ${pristineDir(id)} | head -40`, 10).catch(() => ({ exitCode: 1, output: '' }));
  return grep.output.trim() ? { '(pricing lines)': grep.output } : {};
}
async function readPristineFiles(exec: Exec, id: string): Promise<Record<string, string>> {
  const file = `"\${TMPDIR:-/tmp}/liveshot-src-${id}.b64"`; const CHUNK = 3000;
  try {
    const head = await exec(`node -e ${shq(DUMP_SCRIPT)} ${pristineDir(id)} ${file}`, 20);
    const length = Number(/LEN (\d+)/.exec(head.output)?.[1] || 0);
    if (!length || length > CHUNK * 80) return {};
    let b64 = '';
    for (let k = 0; k * CHUNK < length; k++) b64 += (await exec(`dd if=${file} bs=${CHUNK} skip=${k} count=1 2>/dev/null`, 10)).output.trim();
    const { gunzipSync } = await import('node:zlib');
    return JSON.parse(gunzipSync(Buffer.from(b64, 'base64')).toString('utf8'));
  } finally { await exec(`rm -f ${file}`, 5).catch(() => undefined); }
}

// ---------------------------------------------------------------------------------------------
// Diff guard.
export type DiffVerdict = { ok: true } | { ok: false; reason: string; files: string[] };
type Changed = { file: string; sign: '+' | '-'; text: string; pos: number };
function parseDiff(diff: string): Changed[] {
  const out: Changed[] = []; let file = '', old = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) { const p = line.slice(4).split('\t')[0].trim(); if (p !== '/dev/null') file = p.replace(/^a\//, ''); continue; }
    if (line.startsWith('+++ ')) { const p = line.slice(4).split('\t')[0].trim(); if (p !== '/dev/null') file = p.replace(/^b\//, ''); continue; }
    if (line.startsWith('diff ')) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line); if (hunk) { old = Number(hunk[1]); continue; }
    if (!file || !old) continue;
    if (line.startsWith('-')) { out.push({ file, sign: '-', text: line.slice(1), pos: old }); old++; }
    else if (line.startsWith('+')) out.push({ file, sign: '+', text: line.slice(1), pos: old });
    else if (line.startsWith(' ')) old++;
  }
  return out.map(c => ({ ...c, file: c.file.replace(/^\.\//, '') }));
}
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const LOOSENED: [RegExp, string][] = [
  [/\bthrow\b/, 'a throw statement'],
  [/\bassert\w*\s*\(|\bexpect\s*\(/, 'an assertion'],
  [/\bvalidat\w*\s*\(|\bverify\w*\s*\(/, 'a validation call'],
  [/\b(?:const|let|var)\s+(?:expected|required|allowed)\w*\s*=|^\s*(?:expected|required|allowed)\w*\s*=[^=]/i, 'the expected value of a check'],
  [/\.status\(\s*[45]\d\d\b|\bsendStatus\(\s*[45]\d\d\b|\b(?:error|fail|reject)\w*\(\s*[\w.]+\s*,\s*[45]\d\d\b/, 'an error response'],
];
const DISABLING = /\bif\s*\(\s*(?:false|0|!1)\s*\)|process\.env\.\w*(?:SKIP|DISABLE|BYPASS|NO_?VALID)\w*|^\s*\/\/.*\b(?:validat|assert|throw)/i;
export function checkDiff(diff: string, facts?: AppFacts): DiffVerdict {
  if (/output truncated|diff truncated/.test(diff)) return { ok: false, reason: 'Rejected: the patch is too large to audit; Patch & Prove only accepts small, reviewable fixes.', files: [] };
  const changes = parseDiff(diff);
  const findings: { file: string; detail: string }[] = [];
  const counterpart = (c: Changed) => changes.some(o => o.file === c.file && o.sign !== c.sign && norm(o.text) === norm(c.text));
  for (const c of changes) {
    if (!norm(c.text) || counterpart(c)) continue; // blank or merely moved/re-indented
    const where = `${c.file}:${c.pos}`;
    const fn = facts?.functions.find(f => f.file.replace(/^\.\//, '') === c.file && (c.sign === '-' ? c.pos >= f.start && c.pos <= f.end : c.pos > f.start && c.pos <= f.end));
    if (fn) { findings.push({ file: c.file, detail: `edits ${fn.name}(), a validation function (${where})` }); continue; }
    if (/^\s*(?:import\b|export\s*\{)|\brequire\s*\(/.test(c.text)) continue;
    const symbol = facts?.symbols.find(s => new RegExp(`(?<![\\w$])${s.replace(/\$/g, '\\$')}(?![\\w$])`).test(c.text));
    if (symbol) { findings.push({ file: c.file, detail: `${c.sign === '-' ? 'changes' : 'adds'} a line using ${symbol}, which the failing request's validation compares (${where})` }); continue; }
    const ref = facts?.refs.find(r => c.text.includes(r));
    if (ref && c.sign === '-') { findings.push({ file: c.file, detail: `changes the ${ref} error path (${where})` }); continue; }
    if (c.sign === '-') { const hit = LOOSENED.find(([re]) => re.test(c.text)); if (hit) { findings.push({ file: c.file, detail: `removes ${hit[1]} (${where})` }); continue; } }
    if (c.sign === '+' && DISABLING.test(c.text)) findings.push({ file: c.file, detail: `adds a line that disables a check (${where})` });
  }
  if (!findings.length) return { ok: true };
  return { ok: false, reason: `Rejected: the patch weakens validation instead of fixing the defect — it ${findings[0].detail}${findings.length > 1 ? ` (+${findings.length - 1} more)` : ''}. Patches that loosen checks are never verified, even if the request then succeeds.`, files: [...new Set(findings.map(f => f.file))] };
}

// ---------------------------------------------------------------------------------------------
// Invariants on the replayed response and the state around it.
type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : undefined;
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
export function parseJson(text: string): Json | undefined { try { return obj(JSON.parse(text)); } catch { return undefined; } }
export function parseHttp(output: string): { status: number; body?: Json; error?: { message?: string; ref?: string } } {
  const status = Number(/HTTP (\d{3})\s*$/.exec(output.trim())?.[1] || 0);
  const body = parseJson(output.trim().replace(/\n?HTTP \d{3}\s*$/, ''));
  return { status, body, error: obj(body?.error) as { message?: string; ref?: string } | undefined };
}
const isMoney = (o?: Json): o is Json => !!o && num(o.subtotal) !== undefined && num(o.total) !== undefined;
const applyRule = (rule: DiscountRule, subtotal: number) => { const raw = subtotal * rule.rate; return rule.round === 'none' ? raw : Math[rule.round](raw); };
export type InvariantVerdict = { ok: boolean; summary: string };
export function checkInvariants(o: { replay: Replay; status: number; response?: Json; pre?: Json; post?: Json; rule?: DiscountRule }): InvariantVerdict {
  const label = `${o.replay.method} ${o.replay.path.split('?')[0]} → ${o.status}`;
  const responseSession = obj(o.response?.session), postSession = obj(o.post?.session), preSession = obj(o.pre?.session);
  const order = obj(responseSession?.order) || obj(o.response?.order);
  const newOrder = order || (obj(postSession?.order) && !obj(preSession?.order) ? obj(postSession?.order) : undefined);
  const charged = newOrder || responseSession || postSession;
  const basis = newOrder ? o.pre : o.post; // an order is priced from the cart before the request; otherwise the state after it
  const problems: string[] = [], held: string[] = [], unconfirmed: string[] = [];
  if (!isMoney(charged)) {
    if (isMoney(preSession)) return { ok: false, summary: `${label}, but the response carried no readable totals, so the charged amount could not be checked.` };
    return { ok: true, summary: `${label} · no monetary values involved` };
  }
  const subtotal = num(charged.subtotal)!, total = num(charged.total)!, discount = num(charged.discount) ?? 0;
  // 1. Every totals object is internally consistent.
  const seen = [['charged', charged], ['session', responseSession], ['state after replay', postSession], ['stored order', obj(postSession?.order)]] as const;
  for (const [name, m] of seen) {
    if (!isMoney(m)) continue;
    const expected = num(m.subtotal)! - (num(m.discount) ?? 0) + (num(m.shipping) ?? 0) + (num(m.tax) ?? 0);
    if (num(m.total) !== expected) problems.push(`${name} total ${yen(m.total)} ≠ subtotal ${yen(m.subtotal)} − discount ${yen(num(m.discount) ?? 0)}`);
  }
  held.push('total = subtotal − discount');
  // 2. Subtotal recomputed from the catalog.
  const products = Array.isArray(obj(basis)?.products) ? (obj(basis)!.products as Json[]) : [];
  const price = new Map(products.map(p => [String(p.id), num(p.price)]));
  const lines: { id: string; qty: number; price?: number }[] = Array.isArray(charged.items)
    ? (charged.items as Json[]).map(i => ({ id: String(i.productId ?? i.id), qty: num(i.quantity) ?? 0, price: num(i.price) }))
    : Array.isArray(obj(basis)?.session && obj(obj(basis)!.session)!.cart) ? (obj(obj(basis)!.session)!.cart as Json[]).map(i => ({ id: String(i.productId ?? i.id), qty: num(i.quantity) ?? 0 })) : [];
  let catalogSubtotal: number | undefined;
  if (lines.length && lines.every(l => price.get(l.id) !== undefined)) {
    catalogSubtotal = lines.reduce((s, l) => s + price.get(l.id)! * l.qty, 0);
    const wrongPrice = lines.find(l => l.price !== undefined && l.price !== price.get(l.id));
    if (wrongPrice) problems.push(`${wrongPrice.id} priced ${yen(wrongPrice.price)} but the catalog says ${yen(price.get(wrongPrice.id))}`);
    if (catalogSubtotal !== subtotal) problems.push(`subtotal ${yen(subtotal)} but the cart is worth ${yen(catalogSubtotal)} at catalog prices`);
    else held.push('subtotal matches catalog');
  }
  // 3. Discount follows the app's own coupon rule.
  const basisSession = obj(obj(basis)?.session);
  const coupon = basisSession && 'coupon' in basisSession ? obj(basisSession.coupon) : undefined;
  const base = catalogSubtotal ?? subtotal;
  if (coupon && !o.rule) unconfirmed.push(`the app's ${String(coupon.code ?? 'coupon')} coupon rule could not be found, so the discount ${yen(discount)} cannot be confirmed`);
  else if (coupon && o.rule) {
    const expected = applyRule(o.rule, base);
    if (discount !== expected) problems.push(`discount ${yen(discount)} should be ${yen(expected)} (${+(o.rule.rate * 100).toFixed(2)}% of ${yen(base)} under the app's ${String(coupon.code ?? 'coupon')} rule in ${o.rule.where})`);
    else held.push(`discount = ${+(o.rule.rate * 100).toFixed(2)}% ${String(coupon.code ?? 'coupon')} rule`);
  } else if (basisSession && 'coupon' in basisSession && !coupon && discount !== 0) problems.push(`discount ${yen(discount)} applied with no coupon`);
  // 4. What was stored matches what was returned.
  const stored = obj(postSession?.order);
  if (order && stored && (num(stored.total) !== total || num(stored.discount) !== num(order.discount))) problems.push(`stored order total ${yen(stored.total)} differs from the response ${yen(total)}`);
  const money = `charged ${yen(total)} (subtotal ${yen(subtotal)} − discount ${yen(discount)})`;
  if (problems.length) return { ok: false, summary: `${label} and ${money}, but the result is wrong: ${[...problems, ...unconfirmed].join('; ')}. Not verified.` };
  if (unconfirmed.length) return { ok: false, summary: `${label} and ${money}, but ${unconfirmed.join('; ')}. Not verified.` };
  return { ok: true, summary: `${label} · ${money} · invariants hold (${held.join('; ')})` };
}
