// The contract for spreading tasks over the owner's computers (docs/design/computers.md,
//). Types and signatures only. A task moves whole: wherever it runs,
// its session, hooks, tools and dispatched seats run there; between computers travel only
// the hand-off, events, approvals, reports, and the steps that borrow what one computer alone has.

// 'local', an account host device id, or a computers.json name during migration.
export type ComputerId = string;

export type ComputerStatus = {
  computer: ComputerId; name: string; boot: string; protocol: number; minProtocol?: number;
  triageDuty?: import('../triage/duty.ts').Duty;
  offerRev?: string; features?: string[]; // absent on older peers
  providersRev?: string; subscriptions?: import('../providers/subscriptions.ts').Subscription[];
  cores: number; cpuIdle: number | null; memTotalMiB: number; memFreeMiB: number | null; memPressure: number | null;
  // Sampled by newer heyas; older ones omit them and placement falls back to cpuIdle/memFreeMiB.
  loadPerCore?: number | null;   // 1-minute load average (vm.loadavg) per core
  memIdleMiB?: number | null;    // free + speculative + purgeable, without inactive pages
  swapoutPerS?: number | null;   // swap-out pages per second, smoothed over recent samples
  gpuUtil?: number | null;       // GPU Device Utilization %, averaged over the last few minutes
  runningTasks?: number | null;  // every heya task running here (own and hosted); older heyas lack it
  userActive: boolean | null; onBattery: boolean | null;
  // NO_CAP: no fixed number, load alone decides. A number, not null: an older heya compares it as is.
  capacity: number; running: number;
  reserved: Resources;                       // promised but not yet in the CPU sample
  agents: { kind: string; ready: boolean | 'unknown' }[];
  owns: Capability[];                        // what only this computer has (iPhone, logged-in Chrome …)
  repos: { name: string; head: string }[];   // the owner's repos there, for code tasks
};
// Held with this side's monotonic clock; stale after 45 s.
export type Reading = { status: ComputerStatus; receivedAt: number };

export type Resources = { cpu: number; memMiB: number };
// What one computer alone has; a task elsewhere borrows it step by step (borrow.ts).
// 'apps': Reminders, Calendar, Notes; 'deploy': restarting this computer's own services.
export type Capability = 'iphone' | 'chrome' | 'clipboard' | 'sms' | 'secrets' | 'files' | 'apps' | 'deploy' | 'release-key';

// What a task needs and what moving it costs, from its words, seats and attachments.
export type TaskNeeds = {
  agents: string[]; expect: Resources;        // heavy kinds (browser, build) expect more than one core
  borrows: Capability[];                      // used remotely if it runs away from their owner
  files: Material[]; repo?: string;
  // The computer the task was started on, whose capabilities and files it means.
  home: ComputerId;
  // Why it runs only there: it names that computer or works on its disk.
  stays?: string;
  // What it can only do where these are (: by what each computer has, not by its words): only computers
  // that report them in `owns` take it, the starting one included.
  needs?: Capability[];
};
export type Material = { path: string; bytes: number; sha256: string };   // listed one by one; no folders, .git or deps

export type Placement = { computer: ComputerId; reason: string; pressure: PressureRow[]; excluded?: { computer: ComputerId; why: string }[] };
// Each computer's score after taking the task, and the per-resource shares it came from (logged for review).
export type PressureRow = { computer: ComputerId; value: number; parts?: { cpu: number; mem: number; gpu?: number } };
// Pure. Pressure after taking the task = the tightest of CPU, memory and GPU shares (each as a fraction of that
// computer's capacity, with the budget cut when someone is at the keyboard or it runs on battery), plus a little
// per running task on both sides, plus the cost of what must travel (files, borrow round trips).
// Any doubt — own reading missing, nobody else with a complete fresh reading — stays here;
// another computer wins only by a clear margin.

export type PolicySnapshot = { digest: string; schema: number; guard: unknown; seats: unknown; allow: string[]; persona: string };
export type HandOff = {
  origin: ComputerId; originTask: number; epoch: number; reservation: string;
  title?: string; prompt: string; files: Material[]; policy: PolicySnapshot;
  resume?: { checkpoint: Checkpoint; transcript?: Material; patch?: Material };   // when moved
};
export type Checkpoint = { task: number; epoch: number; seq: number; summary: string; dialogueDelta: string; uncertain: string[] };
export type StopProof = { task: number; epoch: number; computer: ComputerId; boot: string; signature: string };

// Executing side → origin.
export type TaskEvent = { id: string; task: number; epoch: number } & (
  | { kind: 'progress'; status: string; plan?: unknown }
  | { kind: 'ask'; approval: unknown }
  | { kind: 'report'; text: string; images: Material[]; results: Material[] }
  | { kind: 'checkpoint'; checkpoint: Checkpoint }
  | { kind: 'owner-call'; argv: ['decision' | 'memory' | 'schedule' | 'task', ...string[]] });
// Origin → executing side.
export type OwnerInput = { id: string; task: number; epoch: number } & (
  | { kind: 'message'; text: string; files: Material[] }
  | { kind: 'answer'; approval: string; allow: boolean }
  | { kind: 'stop' | 'close' | 'reopen' });

// away.ts — the origin.
export interface Away {
  start(task: number, to: ComputerId, handOff: HandOff): Promise<{ remote: number } | { error: 'full' | 'protocol' | 'policy' | 'unreachable' }>;
  send(input: OwnerInput): void;                         // into the outbox; sent when connected
  receive(from: ComputerId, events: TaskEvent[]): void;  // dedupe by id, apply, ack
  fetch(task: number, what: 'transcript' | 'terminal' | { result: string }): Promise<Buffer>;
}
// hosted.ts — the executing side. Both the snapshot's rules and its own apply; either refuses.
export interface Hosted {
  accept(from: ComputerId, handOff: HandOff): { task: number } | { error: 'full' | 'protocol' | 'policy' };
  input(from: ComputerId, input: OwnerInput): 'ok' | 'stale';
  stop(task: number, epoch: number): Promise<StopProof | undefined>;   // undefined: could not be sure
}
export interface Reserve { reserve(origin: ComputerId, task: number, need: Resources): { token: string } | 'full'; }

// borrow.ts — one step on the computer that owns the capability, judged by its own guard.
export type BorrowCall = { task: number; epoch: number; capability: Capability; argv: string[]; stdin?: string };
export declare function borrow(to: ComputerId, call: BorrowCall): Promise<{ code: number; stdout: string; stderr: string }>;

// move.ts
// A task stays where it was placed: it moves only when the owner says so or its computer is lost (move.ts).
export declare function moveTask(task: number, expectedEpoch: number, to: ComputerId,
  proof: StopProof | 'owner-accepts-risk'): Promise<{ epoch: number } | { error: 'stale' | 'full' | 'unreachable' }>;

// Others' tasks a computer takes when no number is set: more than ever run, so an older heya's `running >= capacity` never holds.
export const NO_CAP = 1000;
