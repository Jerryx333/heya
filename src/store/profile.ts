import { PROFILE_HEADER } from '../agent/owner-labels.ts';
import { callName } from '../agent/personal.ts';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { hashAgentToken } from '../agent/token.ts';
import type { Store } from './index.ts';
// Which side of the owner a memory card is about, where it came from, and when
// the owner last confirmed it (docs/design/memory.md「越用越了解老板」// 「按你的建议做」twice: first the areas, then the reworked
// version after four models and the X / GitHub survey). Its own table, so
// memory_cards and a code-only rollback stay as they are; a card without a row
// is untagged and counts as said.
export const MEMORY_AREAS = [
  ['style', '做事和沟通'], ['life', '生活与健康'], ['people', '身边的人'], ['work', '工作与职业'],
  ['learning', '兴趣与学习'], ['invest', '投资交易'], ['routine', '作息与地点'], ['tools', '设备与工具'],
] as const;
export type MemoryArea = typeof MEMORY_AREAS[number][0];
// said: the owner said it. corrected: the owner corrected heya on it (comes first).
// inferred: heya's guess, waiting for the owner; never injected, gone after 30 days unconfirmed.
export const MEMORY_ORIGINS = ['said', 'corrected', 'inferred'] as const;
export type MemoryOrigin = typeof MEMORY_ORIGINS[number];
export type CardTag = { area: MemoryArea; origin: MemoryOrigin; confirmedAt: number };
export const PROFILE_CHARS = 800, INFERRED_DAYS = 30;
// Caps so no part crowds out the ones after it (style alone filled 800 characters on the live cards).
const RELATED_MAX = 5, CORRECTED_MAX = 8, STYLE_MAX = 10;
// Who the owner is and where: the facts of these areas make the identity part.
const IDENTITY: readonly MemoryArea[] = ['work', 'routine', 'life', 'people'];

export function memoryArea(value: string): MemoryArea {
  if (!MEMORY_AREAS.some(([area]) => area === value)) throw new Error(`Invalid memory area: expected ${MEMORY_AREAS.map(([area]) => area).join(', ')}`);
  return value as MemoryArea;
}
export function memoryOrigin(value: string): MemoryOrigin {
  if (!(MEMORY_ORIGINS as readonly string[]).includes(value)) throw new Error('Invalid memory origin: expected said, corrected or inferred');
  return value as MemoryOrigin;
}

type Statements = { all: StatementSync; get: StatementSync; set: StatementSync; live: StatementSync; cards: StatementSync; stale: StatementSync; archive: StatementSync; bump: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
export function ensureCardTags(db: DatabaseSync): void {
  // cardCreatedAt pins a tag to its card: memory_cards ids are reused after the newest card is deleted
  // (no AUTOINCREMENT), and a new card must not inherit the old one's tag ( codex-sol review).
  db.exec(`CREATE TABLE IF NOT EXISTS memory_card_tags (cardId INTEGER PRIMARY KEY, cardCreatedAt INTEGER NOT NULL, area TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('said','corrected','inferred')), taggedAt INTEGER NOT NULL, confirmedAt INTEGER NOT NULL)`);
}
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    ensureCardTags(db);
    found = {
      all: db.prepare('SELECT t.cardId, t.area, t.origin, t.confirmedAt FROM memory_card_tags t JOIN memory_cards c ON c.id=t.cardId AND c.createdAt=t.cardCreatedAt'),
      get: db.prepare('SELECT t.origin FROM memory_card_tags t JOIN memory_cards c ON c.id=t.cardId AND c.createdAt=t.cardCreatedAt WHERE t.cardId=?'),
      set: db.prepare(`INSERT INTO memory_card_tags(cardId,cardCreatedAt,area,origin,taggedAt,confirmedAt) VALUES (?,?,?,?,?,?)
        ON CONFLICT(cardId) DO UPDATE SET cardCreatedAt=excluded.cardCreatedAt, area=excluded.area, origin=excluded.origin, taggedAt=excluded.taggedAt, confirmedAt=excluded.confirmedAt`),
      live: db.prepare('SELECT createdAt FROM memory_cards WHERE id=? AND archivedAt IS NULL'),
      cards: db.prepare('SELECT id,kind,subject,createdAt,hits FROM memory_cards WHERE archivedAt IS NULL'),
      stale: db.prepare(`SELECT c.id FROM memory_cards c JOIN memory_card_tags t ON t.cardId=c.id AND c.createdAt=t.cardCreatedAt
        WHERE c.archivedAt IS NULL AND t.origin='inferred' AND t.taggedAt<?`),
      archive: db.prepare('UPDATE memory_cards SET archivedAt=? WHERE id=? AND archivedAt IS NULL'),
      // The main session's digest leaves inferred cards out, so a change of origin re-renders it.
      bump: db.prepare("INSERT INTO metadata(key,value) VALUES ('memoryVersion','1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT)"),
    };
    made.set(db, found);
  }
  return found;
}

export function cardTags(db: DatabaseSync): Map<number, CardTag> {
  const rows = statements(db).all.all() as { cardId: number; area: string; origin: string; confirmedAt: number }[];
  return new Map(rows.map(row => [row.cardId, { area: row.area as MemoryArea, origin: row.origin as MemoryOrigin, confirmedAt: row.confirmedAt }]));
}

// Only cards still in use. Tagging is the owner's (or a reviewed) confirmation, so it stamps confirmedAt.
export function tagCard(db: DatabaseSync, id: number, area: string, origin = 'said', now = Date.now()): CardTag {
  const value = { area: memoryArea(area), origin: memoryOrigin(origin), confirmedAt: now };
  db.exec('BEGIN IMMEDIATE');
  try {
    writeTag(db, id, value.area, value.origin, now);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return value;
}
// Inside the caller's transaction: `heya memory add` tags the new card in the
// same commit, so an inferred card is never live untagged ( codex-sol review).
export function writeTag(db: DatabaseSync, id: number, area: string, origin: string, now: number): void {
  const s = statements(db), checked = { area: memoryArea(area), origin: memoryOrigin(origin) };
  const card = s.live.get(id) as { createdAt: number } | undefined;
  if (card === undefined) throw new Error('Memory card not found');
  const before = (s.get.get(id) as { origin: string } | undefined)?.origin;
  s.set.run(id, card.createdAt, checked.area, checked.origin, now, now);
  if ((before === 'inferred') !== (checked.origin === 'inferred')) s.bump.run();
}

// Guesses nobody confirmed within 30 days go to the archive (daily cleanup).
export function expireInferred(db: DatabaseSync, now = Date.now()): number[] {
  const s = statements(db);
  const ids = (s.stale.all(now - INFERRED_DAYS * 86_400_000) as { id: number }[]).map(row => row.id);
  for (const id of ids) s.archive.run(now, id);
  return ids;
}

// Cards as `heya memory list --json` and `search` show them: with area, origin and confirmedAt, null when untagged.
export function withTags<T extends { id: number }>(db: DatabaseSync, cards: T[]): (T & { area: MemoryArea | null; origin: MemoryOrigin | null; confirmedAt: number | null })[] {
  const tags = cardTags(db);
  return cards.map(card => {
    const tag = tags.get(card.id);
    return { ...card, area: tag?.area ?? null, origin: tag?.origin ?? null, confirmedAt: tag?.confirmedAt ?? null };
  });
}

// What a task session starts with: a small working set, not the whole memory
// (four models and the X / GitHub survey agreed a long profile dilutes the
// context). In order, each part only while the budget lasts: what the owner
// corrected heya on; up to five cards related to this task (`related`, from a
// search on its title); how to work with the owner (style); who the owner is
// and where (facts of work, routine, life, people). Titles only; inferred
// cards never. Within a part the most searched come first, then the newest.
export function profileDigest(db: DatabaseSync, budget = PROFILE_CHARS, related: readonly number[] = []): string {
  if (budget <= 0) return '';
  const tags = cardTags(db);
  const rows = (statements(db).cards.all() as { id: number; kind: string; subject: string; createdAt: number; hits: number }[])
    .filter(row => tags.get(row.id)?.origin !== 'inferred')
    .sort((a, b) => b.hits - a.hits || b.createdAt - a.createdAt || b.id - a.id);
  const byId = new Map(rows.map(row => [row.id, row]));
  const parts: [string, typeof rows][] = [
    ['你纠正过的（最要紧）', rows.filter(row => tags.get(row.id)?.origin === 'corrected').slice(0, CORRECTED_MAX)],
    ['和这个任务可能有关', related.flatMap(id => byId.get(id) ?? []).slice(0, RELATED_MAX)],
    ['做事和沟通', rows.filter(row => tags.get(row.id)?.area === 'style').slice(0, STYLE_MAX)],
    [`${callName()}是谁、在哪`, rows.filter(row => row.kind === 'fact' && IDENTITY.includes(tags.get(row.id)?.area as MemoryArea))],
  ];
  const seen = new Set<number>(), lines = [PROFILE_HEADER];
  let length = PROFILE_HEADER.length;
  for (const [label, cards] of parts) {
    let opened = false;
    for (const card of cards) {
      if (seen.has(card.id)) continue;
      const line = `- ${card.subject}`, added = line.length + 1 + (opened ? 0 : label.length + 5);
      if (length + added > budget) break;
      if (!opened) { lines.push(`**${label}**`); opened = true; }
      lines.push(line);
      seen.add(card.id);
      length += added;
    }
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

// The owner in a terminal (no token) may always tag. A session may only on a
// private seat: its own, else its task's, else (main) the configured one.
// `config` is config.json as written (only seats' `private` and agent.seat are
// read, and only `private === true` passes), so a config the CLI need not fully
// validate still decides.
export function checkTagWriter(store: Pick<Store, 'agentSessionByTokenHash' | 'agentTask'>, token: string | undefined,
  config: () => { seats?: Record<string, { private: boolean }>; agent?: { seat?: string } } | undefined): void {
  if (token === undefined || token === '') return;
  const session = store.agentSessionByTokenHash(hashAgentToken(token));
  const settings = config();
  const seat = session?.seat ?? (session && /^task:[1-9]\d*$/.test(session.logical) ? store.agentTask(Number(session.logical.slice(5)))?.seat
    : session?.logical === 'main' ? settings?.agent?.seat : undefined);
  if (!session || !seat || settings?.seats?.[seat]?.private !== true) throw new Error('Invalid memory writer: only the owner or a session on a private seat may set an area or origin');
}
