import { autopilotOn, noteAutopilotWrite } from '../store/autopilot.ts';
import { taskDestinationRound } from '../store/task-destinations.ts';
import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import { requestProvenance } from '../store/index.ts';
import { lang } from '../l10n/index.ts';
import { callName } from './personal.ts';
import { classifyCall, classifyShell, invocations, patchPaths } from './shadow-act.ts';
const simpleInvocations = (command: string): string[][] => invocations(command).texts;
import { inGitTree } from './shadow-flag.ts';
import { highRiskTaskPath, isHeyaRiskRepo, roundRepoPath, roundRepoRoot, ROUND_PATH_COUNT, validRoundPath } from './task-risk-paths.ts';
import { taskTierGitChangedPaths } from './task-tier-git.ts';
import { activeTaskTier } from '../store/task-tiers.ts';
import { redact } from '../security/redact.ts';
import { storeHome } from './task-orders.ts';

const READONLY = /先别改|先别动|先分析|只分析|先看看|不要改|别动手/;
// Program positions only; extend this list when adding another deployment entry point.
export const DEPLOY_SCRIPTS = new Set(['update-local.sh', 'publish-dist.sh', 'install.sh', 'deploy.sh']);
function canonical(path: string): string {
  try { return realpathSync(path); } catch { const up = dirname(path); return up === path ? path : join(canonical(up), basename(path)); }
}
const within = (path: string, root: string) => path === root || path.startsWith(root + sep);
function writableNote(store: Store, path: string, cwd: string): boolean {
  const target = canonical(resolve(cwd, path));
  return [join(storeHome(store), 'agent', 'tasks'), '/tmp', '/private/tmp', tmpdir()].some(root => within(target, canonical(root)));
}
export function readonlyReason(store: Store, session: AgentSession, payload: Record<string, unknown>): string | undefined {
  try {
    if (!session.logical.startsWith('task:')) return;
    const requests = store.prepare("SELECT * FROM agent_requests WHERE logical=? AND status IN ('sending','sent','answered') ORDER BY rowid DESC").all(session.logical) as AgentRequest[];
    const owner = requests.find(r => requestProvenance(r)?.kind === 'owner' || r.originalText != null && requestProvenance(r)?.kind === 'dispatch');
    if (!owner || !READONLY.test(store.ownerRequestText(owner))) return;
    const input = payload.tool_input as Record<string, unknown> | undefined;
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : session.cwd;
    let reject = false;
    if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(String(payload.tool_name))) {
      const path = input?.file_path ?? input?.notebook_path;
      reject = typeof path !== 'string' || !writableNote(store, path, cwd);
    } else if (payload.tool_name === 'apply_patch') {
      const paths = patchPaths(input);
      reject = paths.length === 0 || paths.some(path => !writableNote(store, path, cwd));
    } else if (payload.tool_name === 'Bash') {
      const acts = classifyCall('Bash', input, { cwd });
      if (typeof input?.command === 'string') reject = simpleInvocations(input.command).some(argv => basename(argv[0] ?? '') === 'git' && ['commit', 'push', 'merge', 'rebase', 'reset', 'cherry-pick', 'apply'].includes(gitVerb(argv) ?? ''));
      // Unlike handsoff, version-only edits are writes here. Unknown scripts remain allowed.
      reject ||= acts.acts.some(act => ['edit', 'merge', 'push', 'deploy', 'delete'].includes(act)) || acts.acts.includes('dispatch') && acts.target !== 'reviewer';
    }
    if (reject) return `${callName()}说了先别改：这一轮只读，回报要改哪些、怎么改，等${callName()}点头再做`;
  } catch { /* Optional checks always fail open. */ }
}
export function round(store: Store, session: AgentSession): { key: string; at: number } | undefined {
  const requests = store.inFlightAgentRequests(session.logical);
  if (!requests.length || !session.logical.startsWith('task:')) return;
  const at = session.promptAt ?? Math.min(...requests.map(r => r.updatedAt));
  return { key: `${session.id}:${requests[0]!.batchId ?? requests[0]!.requestId}:${at}`, at };
}
function table(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS agent_round_checks (round TEXT PRIMARY KEY, changed INTEGER NOT NULL DEFAULT 0,
    deployed INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS agent_round_path_edits (round TEXT PRIMARY KEY, riskyPath TEXT)`);
}
function noteRoundPaths(store: Store, key: string, paths: readonly string[], risk?: string): void {
  if (!paths.length) return;
  store.prepare(`INSERT INTO agent_round_path_edits(round,riskyPath) VALUES (?,?) ON CONFLICT(round)
    DO UPDATE SET riskyPath=COALESCE(agent_round_path_edits.riskyPath,excluded.riskyPath)`).run(key, risk ? redact(risk) : null);
}
export function noteRoundTool(store: Store, session: AgentSession, payload: Record<string, unknown>): void {
  try {
    const turn = round(store, session); if (!turn) return;
    const { changed, deployed, paths, riskyPath } = toolFacts(payload, session.cwd);
    if (!changed && !deployed && !paths.length) return;
    table(store);
    store.prepare(`INSERT INTO agent_round_checks(round,changed,deployed) VALUES (?,?,?) ON CONFLICT(round)
      DO UPDATE SET changed=MAX(changed,excluded.changed),deployed=MAX(deployed,excluded.deployed)`).run(turn.key, Number(changed), Number(deployed));
    noteRoundPaths(store, turn.key, paths, riskyPath);
    if (changed || paths.length) recordRoundWrite(store, session, Date.now());
  } catch { /* Recording never holds a tool or task open. */ }
}
export function toolFacts(payload: Record<string, unknown>, fallbackCwd: string): { changed: boolean; deployed: boolean; paths: string[]; riskyPath?: string } {
  const input = payload.tool_input as Record<string, unknown> | undefined;
  const cwd = typeof input?.workdir === 'string' ? input.workdir : typeof payload.cwd === 'string' ? payload.cwd : fallbackCwd;
  const path = input?.file_path ?? input?.notebook_path;
  const tool = String(payload.tool_name);
  const edit = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool) && typeof path === 'string';
  const paths = new Set<string>();
  let riskyPath: string | undefined;
  const notePaths = (names: readonly string[], dir = cwd) => {
    for (const name of names) {
      const path = roundRepoPath(dir, name);
      if (!path) continue;
      paths.add(path.name);
      if (!riskyPath && highRiskTaskPath(path.name, isHeyaRiskRepo(path.root))) riskyPath = path.name;
    }
  };
  const byPatch = tool === 'apply_patch';
  if (edit) notePaths([path]);
  if (byPatch) notePaths(patchPaths(payload.tool_input));
  // Preserve the existing evidence predicate for tools that previously did not
  // count as code edits. Their paths can still trigger a small-tier correction.
  let changed = edit && inGitTree(resolve(cwd, path));
  let deployed = false;
  const command = input?.command ?? input?.cmd;
  if (['Bash', 'shell', 'exec_command', 'local_shell'].includes(tool) && typeof command === 'string') {
    classifyShell(command, { cwd, fileEdit: notePaths });
    if (tool === 'Bash') for (const argv of simpleInvocations(command)) {
      const program = basename(argv[0] ?? '');
      changed ||= program === 'git' && gitVerb(argv) === 'commit';
      deployed ||= DEPLOY_SCRIPTS.has(program) || program === 'heya' && argv[1] === 'daemon' && argv[2] === 'restart'
        || ['wrangler', 'vercel', 'pages'].includes(program) && argv.includes('deploy');
    }
  }
  if (riskyPath) paths.delete(riskyPath);
  return { changed, deployed, paths: (riskyPath ? [riskyPath, ...paths] : [...paths]).slice(0, ROUND_PATH_COUNT), riskyPath };
}
function gitVerb(argv: string[]): string | undefined {
  let i = 1;
  while (i < argv.length) { const word = argv[i++]!; if (['-C', '-c', '--git-dir', '--work-tree'].includes(word)) { i++; continue; } if (!word.startsWith('-')) return word; }
}
export function evidencePage(text: string, cwd: string): boolean {
  if (/^[ \t]*(?:[-*] )?(?:\*\*)?不附证据页[：:][ \t]*(?:\*\*)?[ \t]*[^\s*].*/m.test(text)) return true;
  return !!reportEvidencePage(text, cwd);
}
export function reportEvidencePage(text: string, cwd: string, nonempty = false): string | undefined {
  return text.split('\n').flatMap(line => {
    if (!/^\s*(?:[-*] )?(?:\*\*)?成果[：:]/.test(line)) return [];
    const paths = [...line.replace(/^\s*(?:[-*] )?(?:\*\*)?成果[：:]\s*(?:\*\*)?/, '').matchAll(/\]\((?:<([^>]+)>|([^\)]+))\)|(?:^|[\s：:`])([^\s`\[\]\(\)]*证据\/index\.html)/g)].map(m => m[1] ?? m[2] ?? m[3]!);
    return paths.flatMap(path => {
      if (!path.endsWith('证据/index.html')) return [];
      try {
        const file = resolve(cwd, path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
        const stat = statSync(file);
        return stat.isFile() && (!nonempty || stat.size > 0) ? [file] : [];
      } catch { return []; }
    });
  })[0];
}
// Ignore short English fragments; warn only below 30% Han among readable Latin + Han.
const REPORT_MIN_LATIN = 40;
const REPORT_MIN_HAN_RATIO = 0.30;
function reportLetters(text: string): { latin: number; han: number } {
  let latin = 0, han = 0;
  for (const letter of text) {
    if (/\p{Script=Latin}/u.test(letter)) latin++;
    else if (/\p{Script=Han}/u.test(letter)) han++;
  }
  return { latin, han };
}
// Cheap, language-independent hook prefilter: the daemon owns the current UI language.
export function latinHeavyReport(text: string): boolean {
  const { latin, han } = reportLetters(text);
  return latin >= REPORT_MIN_LATIN && latin > han;
}
function englishReport(text: string): boolean {
  const prose = text
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*(?:\n|$)/gm, ' ')
    .replace(/(`+)[^`\n]*?\1/g, ' ')
    .replace(/^[ \t]*(?:[-*] )?(?:\*\*)?成果[：:].*$/gm, ' ')
    .replace(/^[ \t]*(?:\$ |% )?(?:npm|npx|node|git|curl|rg|PATH=\S+)[ \t]+[^\n]*$/gm, ' ')
    .replace(/https?:\/\/[^\s<>]+/gi, ' ')
    .replace(/(?:[A-Za-z]:\\|~\/|\.{0,2}\/|\b[\w.-]+\/)[^\s<>`，。；：「」（）]+/g, ' ')
    .replace(/\b[\w.-]+\.(?:ts|tsx|js|json|md|html|swift|go|sh|py|txt|log)\b/gi, ' ')
    // Only explicit product names, never arbitrary Title Case English prose.
    .replace(/\b(?:Claude(?: Code)?|Codex|ChatGPT|OpenAI|Anthropic|GitHub|TypeScript|JavaScript|Node(?:\.js)?|Heya|Discord|macOS|iOS|Windows|Linux|Wrangler|Vercel)\b/gi, ' ');
  const { latin, han } = reportLetters(prose);
  return latin >= REPORT_MIN_LATIN && han / (latin + han) < REPORT_MIN_HAN_RATIO;
}
export function roundStopReason(store: Store, session: AgentSession, payload: Record<string, unknown>): string | undefined {
  try {
    if (payload.agent_id !== undefined || payload.stop_hook_active === true || typeof payload.last_assistant_message !== 'string') return;
    const language = lang() === 'zh-Hans' && englishReport(payload.last_assistant_message) ? '回报要用中文写：请用简体中文重写这条回报，命令、路径和代码标识照原样' : undefined;
    // 后台跑完叫醒的轮没有在途请求，也要查语言（ 三次漏网都在这种轮）；不会死循环：退回后的那次 Stop 带 stop_hook_active。
    const turn = round(store, session); if (!turn) return language;
    table(store);
    const facts = store.prepare('SELECT * FROM agent_round_checks WHERE round=?').get(turn.key) as { changed: number; deployed: number; reminded: number } | undefined;
    if (facts?.reminded) return;
    const row = store.prepare("SELECT value FROM metadata WHERE key='startedAt'").get() as { value: string } | undefined;
    const restarted = row && Date.parse(JSON.parse(row.value)) > turn.at;
    const reasons: string[] = [], text = payload.last_assistant_message;
    if (text.includes('已上线') && !facts?.deployed && !restarted) reasons.push('回报写了已上线，但这一轮没看到重启或部署记录：核实后再写，或改成『已推送，还没上线，差……』');
    const state = activeTaskTier(store.db, Number(session.logical.slice('task:'.length)));
    const tier = state?.tier;
    const edit = store.prepare('SELECT riskyPath FROM agent_round_path_edits WHERE round=?').get(turn.key) as { riskyPath: string | null } | undefined;
    if (tier === 'small') {
      const git = state?.git;
      const heyaRepo = git && isHeyaRiskRepo(git.root);
      const riskyPath = edit?.riskyPath ?? (git && taskTierGitChangedPaths(git).find(path => highRiskTaskPath(path, heyaRepo)));
      if (riskyPath) reasons.push(`这一轮改到了 ${redact(riskyPath.slice(0, 1024))}，属于高风险，不能按小改动走。请跑 heya task tier complex "<一句理由>"，按它的步骤做。`);
    }
    const edited = facts?.changed || edit;
    if (!tier && edited) reasons.push('这一轮改了仓库文件，还没报档。请先跑 heya task tier small|simple|complex "<一句理由>"，按输出做。');
    if (tier !== 'small' && edited && !evidencePage(text, session.cwd)) reasons.push('这一轮改了代码，回报请用「成果：…证据/index.html」交付存在的证据页；不适用时写「不附证据页：<理由>」。');
    if (language) reasons.push(language);
    if (!reasons.length) return;
    store.prepare('INSERT INTO agent_round_checks(round,reminded) VALUES (?,1) ON CONFLICT(round) DO UPDATE SET reminded=1').run(turn.key);
    return reasons.join('\n');
  } catch { return; }
}

// Optional checks never replace the existing authorization path.
export function roundCheckOp(store: Store, session: AgentSession, op: string, payload: Record<string, unknown>): Record<string, unknown> | undefined {
  if (op === 'pretool' || op === 'progress') {
    const call = op === 'progress' ? payload.round_call : payload;
    if (!call || typeof call !== 'object') return;
    const reason = readonlyReason(store, session, call as Record<string, unknown>);
    if (reason) return { decision: 'deny', reason, round_readonly: true };
  }
}

export function mergeRoundTools(store: Store, session: AgentSession, tools: unknown): void {
  try {
    const turn = round(store, session); if (!turn || !Array.isArray(tools)) return;
    for (const entry of tools) {
      if (!entry || entry.session !== session.sessionId || typeof entry.at !== 'number' || entry.at < turn.at || entry.at > Date.now()) continue;
      table(store);
      store.prepare(`INSERT INTO agent_round_checks(round,changed,deployed) VALUES (?,?,?) ON CONFLICT(round)
        DO UPDATE SET changed=MAX(changed,excluded.changed),deployed=MAX(deployed,excluded.deployed)`)
        .run(turn.key, Number(entry.changed === true), Number(entry.deployed === true));
      if (entry.changed === true) recordRoundWrite(store, session, entry.at);
      if (Array.isArray(entry.paths)) {
        const paths: string[] = entry.paths.slice(0, ROUND_PATH_COUNT).filter(validRoundPath);
        const root = entry.risky === undefined ? roundRepoRoot(session.cwd) : undefined;
        const risk = entry.risky === true ? paths[0] : entry.risky === undefined
          ? paths.find(path => highRiskTaskPath(path, !!root && isHeyaRiskRepo(root))) : undefined;
        noteRoundPaths(store, turn.key, paths, risk);
        if (paths.length) recordRoundWrite(store, session, entry.at);
      }
    }
  } catch { /* Optional facts fail open. */ }
}

function recordRoundWrite(store: Store, session: AgentSession, at: number): void {
  const id = Number(session.logical.slice(5));
  if (autopilotOn(store.db, id)) noteAutopilotWrite(store.db, id, taskDestinationRound(store.db, id).round, at);
}
