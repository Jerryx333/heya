import { privacyEnabled } from '../../security/outbound.ts';
import { privateTask } from '../../security/privacy-state.ts';
import { privacyOptions } from '../../team/context.ts';
import { projectDescribePrompt, researchPrompt, startTask } from '../../agent/tasks.ts';
import { defaultTimezone } from '../../config/index.ts';
import { searchApp } from './search.ts';
import { hasOutputs, reviewPages } from './pages.ts';
import { findDigestHits, recentDigestTurns } from '../../review/search.ts';
import { localDate } from '../../review/parse.ts';
import { RESEARCH_SLUG, Research, ResearchError, type ResearchTakedown } from './research.ts';
import { jsonObject, only, wellFormed } from './input.ts';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { redactValue } from '../../security/redact.ts';
import { projectPath, MEMORY_ARCHIVE_DAYS, PROJECT_NAME_MAX, type MemoryCard, type MemoryCardEdit, type ProjectCard } from '../../store/index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { SUGGEST_MIN_CHARS, SUGGEST_TEXT_MAX } from './suggest.ts';
import type { AppChannel } from './index.ts';

// The pages beside the chat: memory cards, to-dos, the work records' search, projects and
// adding one, Heya's ⌘K search, the grey-text suggestion, and the Research page.

// A report's body can run to tens of kilobytes, past the other routes' 64 KiB (RESEARCH_BODY_BYTES in index.ts).
const RESEARCH_BODY_CHARS = 500_000;
const RESEARCH_QUESTION_CHARS = 2000;

export function memoryRequest(app: AppChannel, request: AppRequest, response: AppResponse, id?: number): void {
  const json = (card: MemoryCard) => {
    const { recallWhen, ...fields } = card;
    return redactValue({ ...fields, when: recallWhen, purgeAt: card.archivedAt === null ? null : card.archivedAt + MEMORY_ARCHIVE_DAYS * 86_400_000 });
  };
  if (id === undefined) {
    const query = request.query;
    if ([...query.keys()].some(key => !['q', 'archived'].includes(key) || query.getAll(key).length !== 1)
      || (query.has('q') && query.has('archived')) || (query.has('archived') && query.get('archived') !== '1')
      || (query.has('q') && !wellFormed(query.get('q')!))) { response.error(400, 'invalid'); return; }
    const cards = query.has('q') ? app.store.searchCards(query.get('q')!) : query.has('archived') ? app.store.archivedCards()
      : app.store.cards().sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    response.json(200, { cards: cards.map(json) }); return;
  }
  if (!Number.isSafeInteger(id)) { response.error(400, 'invalid'); return; }
  let patch: MemoryCardEdit = {};
  if (request.method !== 'DELETE') {
    const body = jsonObject(request.body);
    if (!body || (request.method === 'POST' ? Object.keys(body).length !== 0
      : !Object.keys(body).length || !only(body, ['kind', 'subject', 'content', 'when']) || Object.values(body).some(value => typeof value !== 'string'))) {
      response.error(400, 'invalid'); return;
    }
    const { when, ...fields } = body;
    patch = { ...fields, ...(when === undefined ? {} : { recallWhen: when }) } as MemoryCardEdit;
  }
  const card = app.store.card(id);
  if (!card) { response.error(404, 'not-found'); return; }
  if (request.method === 'PATCH' && card.archivedAt !== null) { response.error(409, 'archived'); return; }
  try {
    if (request.method === 'PATCH') response.json(200, { card: json(app.store.editCard(id, patch)) });
    else if (request.method === 'POST') response.json(200, { card: json(app.store.restoreCard(id)) });
    else {
      if (card.archivedAt === null) app.store.archiveCard(id, app.now());
      const archived = app.store.card(id);
      if (!archived) response.error(404, 'not-found');
      else response.json(200, { card: json(archived) });
    }
  } catch (error) {
    if (error instanceof Error && /^(Invalid memory |Memory content too long)/.test(error.message)) response.error(400, 'invalid');
    else throw error;
  }
}

// The open-items list `heya todo` keeps; the App may only close one, with a note.
export function todosRequest(app: AppChannel, request: AppRequest, response: AppResponse, id?: number): void {
  if (id === undefined) { response.json(200, redactValue({ items: app.store.openItems(app.now()), pages: [...reviewPages(app.options), ...(hasOutputs(app.store) ? ['outputs'] : [])] })); return; }
  const body = jsonObject(request.body);
  if (!Number.isSafeInteger(id) || !body || !only(body, ['note']) || typeof body.note !== 'string' || !wellFormed(body.note)) { response.error(400, 'invalid'); return; }
  const now = app.now();
  try { app.store.closeOpenItem(id, body.note, now); } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'todo: item not found') response.error(404, 'not-found');
    else if (message === 'todo: item already closed') response.error(409, 'closed');
    else if (message.startsWith('todo: closeNote ')) response.error(400, 'invalid');
    else throw error;
    return;
  }
  const item = app.store.openItems(now).find(row => row.id === id);
  if (!item) response.error(404, 'not-found');
  else response.json(200, redactValue({ item }));
}

// What the Search page says it covers: which Macs, and when a day's records are collected.
export function reviewInfo(app: AppChannel, response: AppResponse): void {
  if (!app.options.reviewInfo) response.error(404, 'no-records');
  else response.json(200, redactValue(app.options.reviewInfo));
}

// `heya review search` as structured hits, without the aliases table.
export function reviewSearch(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const query = request.query, q = query.get('q'), days = query.get('days');
  if ([...query.keys()].some(key => !['q', 'days'].includes(key) || query.getAll(key).length !== 1) || q === null || !q.trim() || !wellFormed(q)
    || (days !== null && (!/^[1-9][0-9]{0,3}$/.test(days) || Number(days) > 3650))) { response.error(400, 'invalid'); return; }
  if (!app.options.reviewDir) { response.error(404, 'no-records'); return; }
  try {
    const { hits, total } = findDigestHits(app.options.reviewDir, q, { today: localDate(app.now(), app.options.timezone ?? defaultTimezone()),
      ...(days === null ? {} : { days: Number(days) }) });
    response.json(200, redactValue({ hits, total }));
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'review: nothing to search for') response.error(400, 'invalid');
    else if (message === 'review: no work records') response.error(404, 'no-records');
    else throw error;
  }
}

// The Search page before any words: the latest turns of the chosen days.
export function reviewRecent(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const query = request.query, days = query.get('days');
  if ([...query.keys()].some(key => key !== 'days' || query.getAll(key).length !== 1)
    || (days !== null && (!/^[1-9][0-9]{0,3}$/.test(days) || Number(days) > 3650))) { response.error(400, 'invalid'); return; }
  if (!app.options.reviewDir) { response.error(404, 'no-records'); return; }
  try {
    response.json(200, redactValue(recentDigestTurns(app.options.reviewDir, { today: localDate(app.now(), app.options.timezone ?? defaultTimezone()),
      ...(days === null ? {} : { days: Number(days) }) })));
  } catch (error) {
    if (error instanceof Error && error.message === 'review: no work records') response.error(404, 'no-records');
    else throw error;
  }
}

// Project cards as `heya project` keeps them; the path goes in the query, since it has `/` and `~`.
export function projectsRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const query = request.query, keys = [...query.keys()];
  const json = (card: ProjectCard) => redactValue(card);
  if (request.method === 'GET') {
    if (keys.some(key => key !== 'q' || query.getAll(key).length !== 1) || (query.has('q') && !wellFormed(query.get('q')!))) { response.error(400, 'invalid'); return; }
    const cards = query.has('q') ? app.store.searchProjects(query.get('q')!) : app.store.projects();
    response.json(200, { projects: cards.map(json) }); return;
  }
  if (request.method === 'DELETE') {
    const path = query.get('path');
    if (keys.some(key => key !== 'path' || query.getAll(key).length !== 1) || path === null || request.body.length) { response.error(400, 'invalid'); return; }
    try { app.store.removeProject(path); } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message === 'Project not found') response.error(404, 'not-found');
      else if (message.startsWith('Invalid project ')) response.error(400, 'invalid');
      else throw error;
      return;
    }
    response.json(200, { ok: true }); return;
  }
  const body = jsonObject(request.body);
  if (!body || !only(body, ['path', 'name', 'summary', 'resources']) || ['path', 'name', 'summary'].some(key => typeof body[key] !== 'string')
    || (body.resources !== undefined && typeof body.resources !== 'string')) { response.error(400, 'invalid'); return; }
  try {
    response.json(200, { project: json(app.store.setProject(body.path as string, body.name as string, body.summary as string, (body.resources as string | undefined) ?? '', app.now())) });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid project ')) response.error(400, 'invalid');
    else throw error;
  }
}

export async function suggestRequest(app: AppChannel, request: AppRequest, response: AppResponse, signal: AbortSignal, deviceId: string): Promise<void> {
  const body = jsonObject(request.body);
  if (!body || !only(body, ['text', 'taskId']) || body.taskId !== undefined && (!Number.isSafeInteger(body.taskId) || Number(body.taskId) < 1) || typeof body.text !== 'string' || [...body.text].length > 4 * SUGGEST_TEXT_MAX) { response.error(400, 'invalid'); return; }
  if (!app.suggester) { response.error(503, 'busy'); return; }
  if ([...body.text.trim()].length < SUGGEST_MIN_CHARS) { response.json(200, { suffix: '' }); return; }
  let suffix: string, outcome: string;
  const started = Date.now();
  try { suffix = await app.suggester.suggest(deviceId, body.text, signal, { mask: privacyEnabled(app.store), options: privacyOptions(app.store),
    privateWork: privacyEnabled(app.store) && (typeof body.taskId === 'number' && !!app.store.agentTask(body.taskId) && privateTask(app.store, body.taskId)) }); outcome = suffix ? 'ok' : 'empty'; }
  catch {
    // A newer draft, a timeout or the relay failing: no grey text, never an error box.
    suffix = ''; outcome = signal.aborted ? 'cancelled' : 'failed';
  }
  // How long the model took and whether it said anything; never the words.
  app.log(`app suggest ${outcome} ${Date.now() - started}ms`);
  if (signal.aborted) return;
  response.json(200, { suffix });
}

// Add project: a task reads the directory and writes the card with `heya project set`.
// The path is absolute or `~/…`, an existing directory without a card yet;
// with `again` it is a card's path, and the task rewrites that card.
export async function projectDescribe(app: AppChannel, request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  const body = jsonObject(request.body);
  if (!body || !only(body, ['path', 'name', 'again']) || typeof body.path !== 'string' || (body.name !== undefined && typeof body.name !== 'string')
    || (body.again !== undefined && typeof body.again !== 'boolean')) { response.error(400, 'invalid'); return; }
  if (!app.options.taskStart) { response.error(503, 'busy'); return; }
  const home = homedir(), given = body.path.trim(), wanted = typeof body.name === 'string' ? body.name.trim() : '';
  const expanded = given === '~' ? home : given.startsWith('~/') ? join(home, given.slice(2)) : given;
  let dir: string;
  try {
    if (!isAbsolute(expanded) || /[\p{Cc}\p{Cs}]/u.test(expanded)) throw new Error('not absolute');
    dir = realpathSync(expanded);
    if (!statSync(dir).isDirectory()) throw new Error('not a directory');
  } catch { response.error(400, 'cwd'); return; }
  let path: string;
  try { path = projectPath(dir, home); } catch { response.error(400, 'invalid'); return; }
  // Again: the card as the App names it (a symlinked path stays the card's), else the folder's.
  const card = (at: string) => { try { const key = projectPath(at, home); return app.store.findProjects(key).find(found => found.path === key); } catch { return undefined; } };
  const existing = card(given) ?? card(dir);
  if (body.again === true && !existing) { response.error(404, 'not-found'); return; }
  if (body.again !== true && existing) { response.error(409, 'exists'); return; }
  if (existing) path = existing.path;
  const name = wanted || existing?.name || basename(dir) || dir;
  if ([...name].length > PROJECT_NAME_MAX || /[\p{Cc}\p{Cs}]/u.test(name)) { response.error(400, 'invalid'); return; }
  const result = await startTask({ title: `${existing ? '重写' : '写'}项目档案：${[...name].slice(0, 40).join('')}`, prompt: projectDescribePrompt(path, name, !!wanted, !!existing), cwd: dir, dirFree: 'ro',
    allow: 'write=none,review=none,draft=none' }, { ...app.options.taskStart, store: app.store, now: app.now, via: 'app',
    seats: app.options.seats, seatRoles: app.options.seatRoles, disabledSeats: () => app.offSeats() });
  if ('error' in result) { response.error(400, result.error); return; }
  app.log(`app project-describe device=${deviceId} task=${result.id}`);
  response.json(200, result); app.push();
}

// The Research page (docs/design.md「Heya 的 Research 页」): research-use's
// reports through its own CLI. A report is the owner's text bound for their
// public site, so it goes out as written: redacting it would put the masks
// into the file on the next save. Warnings and errors carry no CLI text.
export async function researchRequest(app: AppChannel, route: 'research' | 'research-start' | 'research-report' | 'research-action', slug: string | undefined, action: string | undefined,
  request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  const research = app.research;
  if (!research) { response.error(404, 'no-research'); return; }
  if ((route !== 'research' && route !== 'research-start' && !RESEARCH_SLUG.test(slug ?? '')) || (route !== 'research-start' && request.method !== 'PUT' && request.body.length)) {
    response.error(400, 'invalid'); return;
  }
  if (route === 'research-start') { await researchStart(app, research, request, response, deviceId); return; }
  const failed = (error: unknown) => {
    if (!(error instanceof ResearchError)) throw error;
    if (error.code === 'not-found') response.error(404, 'not-found');
    else if (error.code === 'state') response.error(409, 'state-changed');
    else if (error.code === 'timeout') response.error(504, 'research-timeout');
    else response.error(502, error.code === 'deploy' ? 'deploy-failed' : 'research-failed');
  };
  // What a deploy that took a report off left on the site, as the CLI checked it.
  const takedown = ({ deployed, site, expires, warning }: ResearchTakedown) =>
    ({ ok: true, deployed, ...(site ? { site } : {}), ...(expires ? { expires } : {}), ...(warning ? { warning: 'commit' } : {}) });
  if (route === 'research') { try { response.json(200, { reports: await research.list() }); } catch (error) { failed(error); } return; }
  if (request.method === 'GET') { try { response.json(200, { report: await research.show(slug!) }); } catch (error) { failed(error); } return; }
  if (route === 'research-action') {
    try {
      if (action === 'publish') {
        const { live, warning } = await research.publish(slug!);
        app.log(`app research-publish device=${deviceId} live=${live}`);
        response.json(200, { ok: true, live, ...(warning ? { warning: 'commit' } : {}) });
      } else {
        const result = await research.unpublish(slug!);
        app.log(`app research-unpublish device=${deviceId} site=${result.site ?? 'none'}`);
        response.json(200, takedown(result));
      }
    } catch (error) { failed(error); }
    return;
  }
  if (request.method === 'DELETE') {
    try {
      const result = await research.remove(slug!);
      app.log(`app research-remove device=${deviceId} deployed=${result.deployed}${result.site ? ` site=${result.site}` : ''}`);
      response.json(200, takedown(result));
    } catch (error) { failed(error); }
    return;
  }
  const body = jsonObject(request.body);
  const line = (value: unknown, limit: number) => typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\r\n]/.test(value) && wellFormed(value);
  if (!body || !only(body, ['title', 'question', 'body']) || !line(body.title, 200) || !line(body.question, RESEARCH_QUESTION_CHARS)
    || typeof body.body !== 'string' || body.body.length > RESEARCH_BODY_CHARS || !wellFormed(body.body)) { response.error(400, 'invalid'); return; }
  try {
    const { report, changed, deployed, warning } = await research.edit(slug!, { title: (body.title as string).trim(), question: (body.question as string).trim(), body: body.body });
    app.log(`app research-edit device=${deviceId} changed=${changed} deployed=${deployed}`);
    response.json(200, { report, changed, deployed, ...(warning ? { warning: 'commit' } : {}) });
  } catch (error) { failed(error); }
}

// New research: a task writes one report with research-use, up to its preview.
export async function researchStart(app: AppChannel, research: Research, request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  const body = jsonObject(request.body);
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!body || !only(body, ['question']) || !question || question.length > RESEARCH_QUESTION_CHARS || !wellFormed(question)) { response.error(400, 'invalid'); return; }
  if (!app.options.taskStart) { response.error(503, 'busy'); return; }
  const result = await startTask({ prompt: researchPrompt(question, research.home), cwd: research.home, dirFree: 'ro', allow: 'write=none,review=none,draft=none' },
    { ...app.options.taskStart, store: app.store, now: app.now, via: 'app', untitled: true, titleFrom: `调研：${question}`,
      seats: app.options.seats, seatRoles: app.options.seatRoles, disabledSeats: () => app.offSeats() });
  if ('error' in result) { response.error(400, result.error); return; }
  app.log(`app research-start device=${deviceId} task=${result.id}`);
  response.json(200, result); app.push();
}

// Heya's ⌘K beyond what it loaded: `q`, 1 to 200 characters.
export function searchRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const query = request.query, q = query.get('q');
  if ([...query.keys()].some(key => key !== 'q') || query.getAll('q').length !== 1 || q === null || !wellFormed(q) || q.includes('\0')
    || !q.trim() || Array.from(q).length > 200) { response.error(400, 'invalid'); return; }
  response.json(200, searchApp(app.store, q));
}
