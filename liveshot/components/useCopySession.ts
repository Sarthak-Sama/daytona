'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Point } from './LiveshotViewer';
import type { ViewState } from './StateBadge';
import type { Copy } from './CopiesPanel';
import { api, sleep } from './client-api';
import type { Investigation } from '@/lib/types';

export type CaptureMetadata = { id: string; mode: string; createdAt: number; width?: number; height?: number; note?: string; logsTail?: string; debugState?: unknown; sessions: Copy[]; investigationId?: string; latestInvestigationId?: string };
export type Transport = 'proxy' | 'pixels';
type SessionStatus = { status: string; error?: string; transport?: Transport };

/**
 * Owns one viewer's private copy of a capture: STILL → WAKING → LIVE, reset, and the latest diagnosis.
 *
 * A copy can be woken silently (on hover, before the viewer commits). It then boots in the background and
 * stays invisible: `state` only leaves STILL once the viewer `engaged` (clicked), so the still never flickers.
 */
export function useCopySession(captureId: string, initialMetadata?: CaptureMetadata) {
  const [metadata, setMetadata] = useState<CaptureMetadata | undefined>(initialMetadata);
  const [state, setState] = useState<ViewState>('STILL');
  const [sessionId, setSessionId] = useState<string>();
  const [transport, setTransport] = useState<Transport>();
  const [engaged, setEngaged] = useState(false);
  const [error, setError] = useState('');
  const [investigationId, setInvestigationId] = useState<string | undefined>(initialMetadata?.investigationId || initialMetadata?.latestInvestigationId);
  const [diagnosis, setDiagnosis] = useState<Investigation>();
  const [inputCount, setInputCount] = useState(0);
  /** Set while this copy is a branch forked from an earlier recorded step (not the captured moment). */
  const [branchStep, setBranchStep] = useState<number>();
  const firstClick = useRef<Point | null>(null);
  const working = useRef(false); const mounted = useRef(true); const generation = useRef(0);
  const engagedRef = useRef(false); const stateRef = useRef<ViewState>('STILL'); const sessionRef = useRef<string | undefined>(undefined);
  stateRef.current = state; sessionRef.current = sessionId;
  const key = `liveshot:${captureId}`;
  const branchKey = `${key}:branch`;

  const refreshMetadata = useCallback(async () => {
    try { const data = await api<CaptureMetadata>(`/api/captures/${captureId}`); if (!mounted.current) return; setMetadata(data); const latest = data.investigationId || data.latestInvestigationId; if (latest) setInvestigationId(latest); }
    catch (err) { if (mounted.current) setError((err as Error).message); }
  }, [captureId]);

  const waitUntilReady = useCallback(async (id: string, gen: number) => {
    for (let attempt = 0; attempt < 240; attempt++) {
      if (!mounted.current || generation.current !== gen) return;
      const status = await api<SessionStatus>(`/api/sessions/${id}`);
      if (status.status === 'ready') { if (mounted.current && generation.current === gen) { setTransport(status.transport === 'proxy' ? 'proxy' : 'pixels'); setSessionId(id); } return; }
      if (status.status === 'error' || status.status === 'closed') throw new Error(status.error || 'This copy is no longer available. Wake a new one.');
      await sleep(attempt < 20 ? 250 : 500);
    }
    throw new Error('This copy is taking too long to wake. Please retry.');
  }, []);

  const disengage = useCallback(() => { engagedRef.current = false; setEngaged(false); firstClick.current = null; }, []);
  /** Forget the current copy without telling the server (it failed or was replaced). */
  const drop = useCallback(() => {
    generation.current++; working.current = false; sessionStorage.removeItem(key); sessionStorage.removeItem(branchKey);
    setSessionId(undefined); setTransport(undefined); setState('STILL'); setBranchStep(undefined);
  }, [key, branchKey]);

  /** Start (or join) waking a copy. `silent` boots it in the background without showing anything. */
  const wake = useCallback(async (point?: Point, options?: { silent?: boolean }) => {
    if (!options?.silent && !engagedRef.current) {
      engagedRef.current = true; setEngaged(true); firstClick.current = point || null; setError('');
      if (stateRef.current !== 'LIVE') setState('WAKING');
    }
    if (working.current || sessionRef.current) return;
    working.current = true; const gen = ++generation.current;
    try {
      const { sessionId: id } = await api<{ sessionId: string }>(`/api/captures/${captureId}/sessions`, { method: 'POST', body: '{}' });
      if (generation.current !== gen) return;
      sessionStorage.setItem(key, id); await waitUntilReady(id, gen);
      if (generation.current === gen) working.current = false;
      void refreshMetadata();
    } catch (err) {
      if (!mounted.current || generation.current !== gen) return;
      drop();
      if (engagedRef.current) { setError((err as Error).message); disengage(); }
    }
  }, [captureId, key, waitUntilReady, refreshMetadata, drop, disengage]);

  useEffect(() => {
    mounted.current = true; void refreshMetadata(); const interval = setInterval(refreshMetadata, 2000);
    const saved = sessionStorage.getItem(key);
    const savedBranch = Number(sessionStorage.getItem(branchKey)) || undefined;
    if (saved) {
      setBranchStep(savedBranch);
      // Coming back to a copy you already had: it reveals itself as soon as it is ready.
      working.current = true; engagedRef.current = true; setEngaged(true); setState('WAKING'); const gen = ++generation.current;
      void waitUntilReady(saved, gen).then(() => { if (generation.current === gen) working.current = false; }).catch(() => { if (mounted.current && generation.current === gen) { sessionStorage.removeItem(key); sessionStorage.removeItem(branchKey); setBranchStep(undefined); setState('STILL'); working.current = false; engagedRef.current = false; setEngaged(false); } });
    }
    return () => { mounted.current = false; generation.current++; working.current = false; clearInterval(interval); };
  }, [key, branchKey, refreshMetadata, waitUntilReady]);

  const reset = useCallback(async () => {
    const old = sessionRef.current; drop(); disengage(); setError(''); setInputCount(0);
    if (old) try { await api(`/api/sessions/${old}`, { method: 'DELETE' }); } catch (err) { setError((err as Error).message); }
    void refreshMetadata();
  }, [drop, disengage, refreshMetadata]);

  /** Throw away this copy and immediately wake a fresh one from the captured moment. */
  const newCopy = useCallback(async () => { await reset(); await wake(); }, [reset, wake]);

  /**
   * Fork from an earlier recorded step: throw this copy away, ask the server for a fresh copy replayed up to
   * `atStep`, and go live in it as soon as it is ready (engaged, never silent, no click to replay).
   */
  const branch = useCallback(async (atStep: number) => {
    // Swap copies without passing through STILL, so the final still never flashes as if it were step N.
    const old = sessionRef.current; drop(); setInputCount(0);
    if (old) void api(`/api/sessions/${old}`, { method: 'DELETE' }).catch(() => undefined);
    engagedRef.current = true; setEngaged(true); firstClick.current = null; setError('');
    setBranchStep(atStep); setState('WAKING');
    working.current = true; const gen = ++generation.current;
    try {
      const { sessionId: id } = await api<{ sessionId: string }>(`/api/captures/${captureId}/sessions`, { method: 'POST', body: JSON.stringify({ atStep }) });
      if (generation.current !== gen) return;
      sessionStorage.setItem(key, id); sessionStorage.setItem(branchKey, String(atStep));
      await waitUntilReady(id, gen);
      if (generation.current === gen) working.current = false;
      void refreshMetadata();
    } catch (err) {
      if (!mounted.current || generation.current !== gen) return;
      drop(); setError((err as Error).message); disengage();
    }
  }, [captureId, key, branchKey, waitUntilReady, refreshMetadata, drop, disengage]);

  useEffect(() => {
    if (!investigationId) return; let stopped = false; let timeout: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await api<Investigation>(`/api/investigations/${investigationId}`); if (stopped) return; setDiagnosis(data);
        // Keep polling briefly after "done": the fix verification can land after the report.
        if (data.status === 'starting' || data.status === 'running') timeout = setTimeout(poll, 1500);
        else if (data.status === 'done' && !data.fixVerification) timeout = setTimeout(poll, 4000);
      } catch { if (!stopped) timeout = setTimeout(poll, 3000); }
    }
    void poll(); return () => { stopped = true; clearTimeout(timeout); };
  }, [investigationId]);

  const onViewerReady = useCallback(() => { setState('LIVE'); working.current = false; }, []);
  const onViewerError = useCallback((message: string) => {
    if (!engagedRef.current) { drop(); return; } // a background copy failed: nobody saw it, try again on the next click
    setError(message);
    if (stateRef.current === 'WAKING') { drop(); disengage(); }
  }, [drop, disengage]);
  const onInputComplete = useCallback(() => setInputCount(n => n + 1), []);

  return { metadata, state, sessionId, transport, engaged, error, setError, investigationId, setInvestigationId, diagnosis, inputCount, firstClick, wake, reset, newCopy, branch, branchStep, refreshMetadata, onViewerReady, onViewerError, onInputComplete };
}
export type CopySession = ReturnType<typeof useCopySession>;
