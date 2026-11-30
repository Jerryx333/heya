export type Source = 'github';                 // 以后 'crash' | 'feedback' | 'release'
export type EventKind = 'issue' | 'pr' | 'ci';
export type Category = 'reply_close' | 'fix' | 'review' | 'ignore';

/** 来源适配器交出的事件。不含密钥；title/body 是不可信外部数据。 */
export type RawEvent = {
  source: Source; kind: EventKind;
  /** 去重键：issue:<owner/repo>#<n> | pr:<owner/repo>#<n> | ci:<owner/repo>:<workflowId>:<headSha>
   *  同一 run 的重跑（run_attempt 变）和同一提交上同一工作流的再次运行都归这一个键。 */
  key: string;
  repo: string; url: string; title: string; author: string; authorIsBot: boolean;
  repoPrivate: boolean; repoFork: boolean; repoOwner: string;
  body: string;                 // 截到 8 KB；CI：失败的 job/步骤名 + 失败步骤日志尾 4 KB
  ci?: { runId: number; attempt: number; workflowId: number; headSha: string };
  occurredAt: number;
};

export type Scope = 'auto' | 'ask-first' | 'ignore';

/** 状态机：只能经 store/triage.ts 的条件更新推进（WHERE state=<前一状态>）。
 *  received → classified → done
 *  received → done（规则闸判 ignore，不问 Jev）
 *  received 上 Jev 失败：attempts+1、retryAt 退避（1 分钟、5 分钟，取 Retry-After 较长者）；第 3 次失败 → classified(category=null)
 *  classified → held（配额/暂停/刷屏）→ 到点回 classified 再决定
 *  done 的落地见 Outcome。 */
export type EventState = 'received' | 'classified' | 'held' | 'claimed' | 'done';
export type Outcome =
  | { kind: 'elsewhere'; computer: string; state: 'claimed' | 'done' }
  | { kind: 'ignored'; reason: string }
  | { kind: 'superseded'; reason: string }              // CI 最新一次已转好 / issue、PR 已关
  | { kind: 'task'; taskId: number; role: 'fix' | 'review' }
  | { kind: 'joined'; taskId: number }                  // 同仓库同工作流的再次失败，补进还开着的修复任务
  | { kind: 'card'; proposalId: number } | { kind: 'card'; questionId: string };               // 回复草稿卡 / 「要不要开单」卡 / 「Jev 没判出」卡 / 汇总卡

export type TriageEvent = RawEvent & {
  id: number; state: EventState; attempts: number; retryAt?: number; pausedAt?: number; taskAttempts?: number;
  scope?: Scope; scopeReason?: string;
  category?: Category | null; confidence?: number; jevMs?: number;
  outcome?: Outcome; receivedAt: number; updatedAt: number;
};
