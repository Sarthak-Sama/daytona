export type Mode = 'fork' | 'hot-snapshot' | 'rehydrate' | 'mock' | 'local';

export interface Capture {
  id: string;                 // nanoid(10), also the share-link token
  createdAt: number;
  mode: Mode;
  stillPath: string;          // .data/captures/<id>.jpg
  width: number; height: number;
  sourceRef: string;          // capture VM id | snapshot name | path to state.json
  logsTail: string;           // last 200 lines of shop/logs/app.log at capture time
  debugState: unknown;        // GET /api/debug/state at capture time
  note?: string;              // optional tester note ("checkout isn't working")
}

export interface Session {
  id: string;                 // nanoid(16); secret, grants control of one copy
  captureId: string | null;   // null for the tester's session on the golden VM
  kind: 'tester' | 'human' | 'ai';
  label: string;              // "You", "Copy 2", "AI Detective"
  sandboxId: string;
  status: 'starting' | 'ready' | 'error' | 'closed';
  error?: string;
  createdAt: number; lastInputAt: number;
  /** 'proxy': same-origin iframe through /api/sessions/[id]/proxy/ (60fps native). 'pixels' (default): screenshot streaming. */
  transport?: 'proxy' | 'pixels';
  /** Fork From Any Step: the recorded step this copy was rebuilt at (state replayed from a fresh shop). */
  atStep?: number;
}

export interface Investigation {
  id: string; captureId: string; sessionId: string;
  status: 'starting' | 'running' | 'done' | 'error';
  model: string; provider: string;
  steps: AgentStep[];         // appended live; the UI polls this
  report?: BugReport;
  error?: string;
  startedAt?: number; finishedAt?: number;
  /** Patch & Prove: the Detective applied a fix in its own copy and verified it live. */
  fixVerification?: FixVerification;
}

export interface FixVerification {
  status: 'verified' | 'failed' | 'skipped';
  diff: string;               // unified diff of the patch applied, against the original shop files
  fixedSessionId?: string;    // live session (the AI copy) running the patched app
  checkSummary: string;       // e.g. "POST /api/checkout returned 200 OK (charged ¥5,760)"
}

/** Events sent by the injected proxy shim to POST /api/sessions/[id]/telemetry. */
export type TelemetryEvent =
  | { type: 'console'; level: 'log' | 'info' | 'warn' | 'error' | 'debug'; text: string; stack?: string; t?: number }
  | { type: 'step'; action: 'click'; x: number; y: number; target: { label: string; testId?: string; role?: string; tag: string; text?: string }; t?: number };

export interface AgentStep {
  n: number;
  kind: 'thought' | 'command' | 'report';
  text?: string;              // model's short reasoning, if any
  command?: string; exitCode?: number; output?: string;   // output truncated to 4000 chars
  ms?: number;
}

export interface BugReport {
  title: string;
  observedError: string;
  reproSteps: string[];
  rootCause: string;
  evidence: { step: number; excerpt: string }[];   // step = AgentStep.n of a command
  suggestedFix: string;
  confidence: number;         // 0..1
  uncertainty: string;
}
