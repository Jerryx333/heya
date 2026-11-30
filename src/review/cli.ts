import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { Store } from '../store/index.ts';
import { readConfig, readSearchSettings, defaultTimezone } from '../config/index.ts';
import { checkHistoryAccess } from '../agent/history.ts';
import { searchDigests } from './search.ts';
import { redact } from '../security/redact.ts';
import { collect, validDate } from './collect.ts';
import { exec } from './exec.ts';
import { reviewStatus } from './status.ts';
import { localDate } from './parse.ts';
import { digestParts } from './digest.ts';
const namePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
export async function reviewCli(home: string, group: string, args: string[]): Promise<number> {
  const print = (value: unknown) => console.log(redact(JSON.stringify(value)));
  const [action, ...rest] = args;
  if (group === 'review' && action === 'collect') {
    if (rest.length > 1) throw new Error('review: invalid arguments');
    let config; try { config = readConfig(home); } catch { throw new Error('review: cannot read config'); }
    if (!config.review) throw new Error('review: not configured');
    try { print(await collect(home, config, { exec, now: Date.now, sleep: ms => new Promise(r => setTimeout(r, ms)), homeDir: homedir() }, { from: rest[0] })); }
    catch (e) { if (e instanceof Error && ['review collect already running', 'review: invalid date'].includes(e.message)) throw e; throw new Error('review: collect failed'); }
    return 0;
  }
  if (group === 'review' && action === 'search') {
    let days: number | undefined, words = rest;
    if (rest[0] === '--days') {
      if (!/^[1-9]\d{0,3}$/.test(rest[1] ?? '') || Number(rest[1]) > 3650) throw new Error('review: --days expects 1 to 3650');
      days = Number(rest[1]); words = rest.slice(2);
    }
    if (!words.length) throw new Error('review: invalid arguments');
    let config; try { config = readConfig(home); } catch { throw new Error('review: cannot read config'); }
    if (!config.review) throw new Error('review: no work records');
    // Like `heya history`: the owner, or the main session on a private seat; never a task or channel session.
    const token = process.env.HEYA_AGENT_TOKEN;
    if (token) {
      let store: Store; try { store = new Store(join(home, 'heya.db')); } catch { throw new Error('review: database unavailable'); }
      try { checkHistoryAccess(store, token, config.seats, config.agent?.seat); }
      catch { throw new Error('review: only the main session can search work records'); }
      finally { store.close(); }
    }
    try {
      console.log(searchDigests(join(home, 'review'), words.join(' '),
        { today: localDate(Date.now(), config.timezone ?? defaultTimezone()), ...(days === undefined ? {} : { days }), aliases: readSearchSettings(home).aliases }));
    } catch (e) { if (e instanceof Error && e.message.startsWith('review: ')) throw e; throw new Error('review: search failed'); }
    return 0;
  }
  const valid = group === 'review'
    ? ((['status', 'pending'].includes(action) && rest.length === 1 && rest[0] === '--json') || (action === 'done' && rest.length === 2))
    : ((action === 'add' && (rest.length === 2 || rest.length === 3)) || (action === 'list' && rest.length === 1 && rest[0] === '--json') || (action === 'update' && (rest.length === 2 || rest.length === 3)) || (action === 'close' && rest.length === 2) || (action === 'rm' && rest.length === 1));
  if (!valid) throw new Error(`${group}: invalid arguments`);
  if (group === 'review' && action === 'done') {
    if (!namePattern.test(rest[0])) throw new Error('review: invalid source');
    if (!validDate(rest[1])) throw new Error('review: invalid date');
  }
  if (group === 'todo' && ['update', 'close', 'rm'].includes(action) && (!/^[1-9]\d*$/.test(rest[0]) || !Number.isSafeInteger(Number(rest[0])))) throw new Error('todo: invalid id');
  let store: Store; try { store = new Store(join(home, 'heya.db')); } catch { throw new Error(`${group}: database unavailable`); }
  try {
    if (group === 'todo') {
      if (action === 'add') print({ id: store.addOpenItem(rest[0], rest[1], rest[2], Date.now()) });
      else if (action === 'list') print(store.openItems(Date.now()));
      else { if (action === 'update') store.updateOpenItem(Number(rest[0]), rest[1], Date.now(), rest[2]); else if (action === 'close') store.closeOpenItem(Number(rest[0]), rest[1], Date.now()); else store.removeOpenItem(Number(rest[0])); print({ ok: true }); }
    } else if (action === 'status') print(reviewStatus(home, store.db));
    else if (action === 'done') {
      if (!store.markReviewed(rest[0], rest[1], Date.now())) throw new Error('review: day not found or already reviewed'); print({ ok: true });
    } else {
      let timezone = defaultTimezone(); try { timezone = readConfig(home).timezone ?? timezone; } catch { /* Default timezone. */ }
      const pending = [];
      for (const row of store.pendingReview(localDate(Date.now(), timezone))) {
        if (!namePattern.test(row.source) || !validDate(row.date)) continue;
        const path = resolve(home, 'review', 'digests', row.source, row.date + '.md');
        let text: string; try { text = readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
        pending.push({ source: row.source, date: row.date, path, turns: row.turns, parts: digestParts(text) });
      }
      print(pending);
    }
  } catch (e) { if (e instanceof Error && /^(review: |todo: )/.test(e.message)) throw e; throw new Error(`${group}: operation failed`); }
  finally { store.close(); }
  return 0;
}
