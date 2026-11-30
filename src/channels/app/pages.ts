import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { outputResolver } from '../../store/outputs.ts';
import { outputLines } from '../../agent/outputs.ts';
import { reportParts } from '../../agent/report-parts.ts';
import { requestProvenance, type AgentRequest, type Store } from '../../store/index.ts';
import { restoreRequest } from '../../store/request-archive.ts';
import { readToolkit } from '../../toolkit/index.ts';

// Read-only data the App's Review pages show beside the core's own.

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// A few sentences on each repository of a day, by owner/repo, as the job wrote
// them; none when the file is
// missing or not in shape. The file is the model's writing: only short strings
// under a repository's name are taken.
const GITHUB_REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export function githubIntros(dir: string | undefined, date: string): Record<string, string> {
  if (!dir) return {};
  let value: unknown;
  try { value = JSON.parse(readFileSync(join(dir, `${date}.json`), 'utf8')); } catch { return {}; }
  const repos = record(value) ? value.repos : undefined;
  if (!record(repos)) return {};
  const intros: Record<string, string> = {};
  for (const [repo, text] of Object.entries(repos).slice(0, 50))
    if (GITHUB_REPO.test(repo) && typeof text === 'string' && text.trim()) intros[repo] = Array.from(text.trim()).slice(0, 600).join('');
  return intros;
}

// The Review pages beside the core's own that this heya has, for GET
// /api/todos: Research with a research-use repository, GitHub with the
// github_daily job, Toolkit once the daily check has found a tool. A heya Heya set
// up for a friend has none of them, and the App leaves them out.
export function reviewPages(options: { researchHome?: string; githubIntros?: string; toolkitHome?: string }): string[] {
  const toolkit = options.toolkitHome ? readToolkit(options.toolkitHome) : undefined;
  return [...(options.researchHome ? ['research'] : []), ...(options.githubIntros ? ['github'] : []), ...(toolkit?.tools.length ? ['toolkit'] : [])];
}

// The Toolkit page: the last daily check of `use` on each Mac, without the
// record of what the owner was already told.
export function toolkitView(home: string | undefined): unknown {
  const toolkit = home ? readToolkit(home) : undefined;
  if (!toolkit) return { checkedAt: null, machines: [], tools: [] };
  const { alerted: _alerted, ...view } = toolkit;
  return view;
}

// The Outputs page: the files tasks named on their 「成果：」 lines (agent/outputs.ts),
// newest report first, each path once (its latest report). Mac only: the paths are this Mac's.
// Only a report's own words count, not heya's header quoting the owner. A file gone since is
// listed as missing; remote metadata is cached, file contents are only read on download.
export type TaskOutput = { task: number; title: string; ref: string; at: number; path: string; name: string;
  folder: boolean; size: number | null; modifiedAt: number | null; missing?: true; elsewhere?: string; reason?: 'too-large' | 'unsupported' };
const OUTPUT_REPORTS = 500, OUTPUTS_SHOWN = 300;
function outputReports(store: Store, limit: number): AgentRequest[] {
  // Archived reports too: their text comes back from heya-archive.db. Only those go through the JS function:
  // Heya asks after every tasks frame (hasOutputs), and handing each report's text to JS made this scan 3× slower.
  return (store.db.prepare("SELECT * FROM agent_requests WHERE requestId LIKE 'task-report:%' AND CASE WHEN archivedAt IS NULL THEN content LIKE '%成果%' ELSE heya_request_content(requestId,content,archivedAt) LIKE '%成果%' END ORDER BY createdAt DESC, rowid DESC LIMIT ?")
    .all(limit) as AgentRequest[]).map(row => restoreRequest(store.db, row));
}
function reportOutputs(request: AgentRequest): { task: number; paths: string[] } | undefined {
  const source = requestProvenance(request);
  if (source?.kind !== 'task' || source.event !== 'report') return;
  const { paths } = outputLines(reportParts(source.task, request.content)[0]);
  return paths.length ? { task: source.task, paths } : undefined;
}
export function taskOutputs(store: Store, onlyPath?: string): TaskOutput[] {
  const resolve = outputResolver(join(dirname(store.attachmentsDir), 'agent'));
  const seen = new Set<string>(), outputs: TaskOutput[] = [];
  for (const request of outputReports(store, OUTPUT_REPORTS)) {
    const found = reportOutputs(request);
    if (!found) continue;
    const task = store.agentTask(found.task), title = task?.title ?? '';
    for (const path of found.paths) {
      if (seen.has(path) || seen.size >= OUTPUTS_SHOWN) continue;
      seen.add(path);
      if (onlyPath !== undefined && path !== onlyPath) continue;
      const base = { task: found.task, title, ref: `report:${request.requestId}`, at: request.createdAt, path, name: basename(path) || path };
      const resolved = resolve(found.task, task?.machine, path);
      if (resolved && 'file' in resolved) {
        const { stat } = resolved;
        outputs.push({ ...base, folder: stat.isDirectory(), size: stat.isDirectory() ? null : stat.size, modifiedAt: Math.round(stat.mtimeMs) });
      } else outputs.push({ ...base, folder: false, size: null, modifiedAt: null, missing: true,
        ...(resolved ? { elsewhere: resolved.elsewhere, reason: resolved.reason, size: resolved.size } : {}) });
      if (onlyPath !== undefined) return outputs;
    }
  }
  return outputs;
}
// Whether the Review group shows Outputs: once a task has named a file.
export const hasOutputs = (store: Store): boolean => outputReports(store, 50).some(request => !!reportOutputs(request));
