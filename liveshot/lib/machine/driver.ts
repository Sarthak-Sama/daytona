import type { Capture, Mode, TelemetryEvent } from '../types';
import type { Recording } from '../recorder';

export interface BranchPlan { requests: { method: string; path: string; body?: string }[]; checkout: boolean; url?: string }

export interface MachineDriver {
  mode: Mode;
  capture(goldenSandboxId: string, captureId: string): Promise<{ sourceRef: string }>;
  spawn(capture: Capture, name: string): Promise<{ sandboxId: string }>;
  screenshot(sandboxId: string): Promise<{ base64: string; mime: string }>;
  input(sandboxId: string, ev: InputEvent): Promise<void>;
  exec(sandboxId: string, command: string, opts?: { cwd?: string; timeoutSec?: number }):
    Promise<{ exitCode: number; output: string }>;
  destroy(sandboxId: string): Promise<void>;
  /** Optional: browser-level recording (steps, console, network). Local mode only. */
  recording?(sandboxId: string): Recording | undefined;
  stepThumb?(sandboxId: string, n: number): Buffer | undefined;
  resetRecording?(sandboxId: string): Promise<void>;
  /** Optional: lightweight backend-only copy (no browser) for proxy-transport viewer sessions. */
  spawnProxy?(capture: Capture, name: string): Promise<{ sandboxId: string }>;
  /**
   * Optional: fork from any step. A fresh proxy copy from the INITIAL state (no saved state), with the
   * mutating requests replayed in order. Failing replays (e.g. the bug's 500) are expected and ignored.
   */
  spawnProxyAt?(capture: Capture, name: string, plan: BranchPlan): Promise<{ sandboxId: string }>;
  /** Optional: upstream origin of the app inside this machine, e.g. http://127.0.0.1:51234. */
  proxyOrigin?(sandboxId: string): Promise<string | undefined>;
  /** Optional: page metadata restored with the capture (url + whether the checkout drawer was open). */
  capturePageMeta?(sandboxId: string): Promise<{ url: string; checkout: boolean }>;
  /** Optional: append shim/proxy telemetry into this machine's Recording. */
  appendTelemetry?(sandboxId: string, event: TelemetryEvent): void;
  /** Optional: restart the app server (node server.js) in place, keeping state.json. Used by Patch & Prove. */
  restartApp?(sandboxId: string): Promise<void>;
}

export type InputEvent =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right'; double?: boolean }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string; modifiers?: string[] }
  | { type: 'scroll'; x: number; y: number; direction: 'up' | 'down'; amount?: number }
  | { type: 'nav'; action: 'back' | 'forward' | 'reload' };
