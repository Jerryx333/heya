// English's service in Heya's website demo: the plugin's own code
// (english-learn/node, bundled by build.mjs with fs/path/crypto in the page),
// answering what Heya's English page asks, as server.ts does on a Mac.
// window.heyaEnglish.route(method, path, body) → {status, body, base64?}.
import starter from 'english-learn/starter/starter-everyday.json';
import { preload, restore, reset } from './fs.ts';
import { APIError, Data, object, requireValue } from 'english-learn/data.ts';
import { allItems, allPacks, PACK_ID, seedStarter } from 'english-learn/packs.ts';
import { packItem, recordTyping, setSession, stats } from 'english-learn/practice.ts';

const ROOT = '/data', STARTER = '/starter';
preload(`${STARTER}/starter-everyday.json`, JSON.stringify(starter));
restore();
let data: Data;
function open() {
  try {
    data = new Data(ROOT);
    seedStarter(ROOT, STARTER);
    const p = data.progress();
    if (!object(p) || (p.typing !== undefined && !object(p.typing))) throw new Error('bad progress');
  } catch {
    reset(); // what was kept does not read: start the course again
    data = new Data(ROOT);
    seedStarter(ROOT, STARTER);
  }
}
open();

type Answer = { status: number; body: string; base64?: boolean };
const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });

// Keep the v2 lesson state alongside the plugin's daily statistics.
function catalog(packs: any[], p: any) {
  const courses: any[] = [], own: any[] = [];
  for (const pack of packs) {
    const progress = p.lessons?.[pack.id] ?? {};
    const row = { id: pack.id, title: pack.title, topic: pack.topic, count: pack.items.length,
      typed: pack.items.filter((i: any) => p.typing?.[i.id]?.n).length,
      position: progress.position ?? 0, studied: progress.studied ?? 0 };
    if (pack.course) {
      let course = courses.find(c => c.id === pack.course.id);
      if (!course) { course = { ...pack.course, lessons: [] }; courses.push(course); }
      course.lessons.push({ ...row, pack: pack.id, lesson: pack.lesson });
    } else own.push(row);
  }
  for (const course of courses) course.lessons.sort((a: any, b: any) => a.lesson - b.lesson);
  const current = packs.some(pack => pack.id === p.currentPack) ? p.currentPack
    : courses[0]?.lessons[0]?.pack ?? own[0]?.id ?? null;
  return { version: 2, courses, packs: own, current };
}

// Demo store installation flags live with progress; bundled content needs no network.
const storeCourses = [
  { id: 'daily', title: '日常英语入门', description: '从问候和日常表达开始。', version: 1 },
  { id: 'travel', title: '旅行英语', description: '练习出门时用得上的表达。', version: 2 },
];
function storePacks(p: any) {
  return storeCourses.filter(c => p.demoStore?.[c.id]).map(c => ({
    ...starter, id: `store-${c.id}`, title: c.title, course: { id: c.id, title: c.title }, lesson: 1,
    items: starter.items.map((item: any) => ({ ...item, id: `${c.id}-${item.id}` })),
  }));
}
function demoPacks() { return [...allPacks(ROOT), ...storePacks(data.progress())]; }
function storeRows(p: any) {
  return storeCourses.map(c => ({ ...c, lessons: 1, sentences: starter.items.length,
    size: new TextEncoder().encode(JSON.stringify(starter)).length,
    installed: p.demoStore?.[c.id] ?? 0, update: !!p.demoStore?.[c.id] && p.demoStore[c.id] < c.version }));
}

async function audio(text: string, rate: string): Promise<Answer> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${rate}\n${text}`));
  const key = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  const res = await fetch(`english-audio/${key}.m4a`);
  if (!res.ok) return json(500, { error: 'audio-failed' });
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { status: 200, body: btoa(bin), base64: true };
}

async function route(method: string, target: string, text: string, again = true): Promise<Answer> {
  const url = new URL(target, 'http://demo'), path = url.pathname;
  try {
    if (method === 'GET') {
      const packs = demoPacks(), items = allItems(packs), p = data.progress();
      if (path === '/api/store') return json(200, { version: 1, courses: storeRows(p), source: 'cache' });
      if (path === '/api/packs/build') return json(200, { jobs: [] });
      if (path === '/api/packs') return json(200, catalog(packs, p));
      if (path === '/api/session') return json(200, { version: 1, session: p.heyaSession ?? null, today: stats(p) });
      if (path === '/api/practice') {
        const pack = url.searchParams.get('pack');
        requireValue(pack && PACK_ID.test(pack), 'bad pack');
        const got = packs.find(x => x.id === pack);
        if (!got) throw new APIError('no pack', 404);
        const number = (key: string, fallback: number) => {
          const raw = url.searchParams.get(key);
          requireValue(raw === null || /^\d+$/.test(raw), `bad ${key}`);
          const n = raw === null ? fallback : Number(raw);
          requireValue(Number.isSafeInteger(n) && n >= 0, `bad ${key}`);
          return n;
        };
        const from = number('from', p.lessons?.[pack!]?.position ?? 0);
        const limit = number('limit', 20);
        const rows = got.items.slice(from, from + (limit === 0 ? 1000 : Math.min(limit, 1000)));
        return json(200, { version: 1, lang: 'en', pack, items: rows.map(packItem), left: got.items.length, today: stats(p) });
      }
      if (path === '/api/audio') return audio(url.searchParams.get('text') || '', url.searchParams.get('rate') || '1');
    } else if (method === 'POST') {
      let body: any;
      try { body = text ? JSON.parse(text) : {}; } catch { throw new APIError('invalid'); }
      requireValue(object(body));
      // A course of one's own needs an AI: not in the demo.
      if (path === '/api/packs/build' || /^\/api\/packs\/build\/[a-f0-9-]+\/retry$/.test(path)) return json(503, { error: 'demo' });
      if (path === '/api/audio/prepare') return json(202, { queued: 0 });
      const p = data.progress(), known = new Set(allItems(demoPacks()).map(i => i.id));
      if (path === '/api/store/install' || path === '/api/store/remove') {
        const course = storeCourses.find(c => c.id === body.id);
        requireValue(course, 'bad course');
        const demoStore = { ...p.demoStore, [course.id]: path.endsWith('/install') ? course.version : 0 };
        const updated = { ...p, demoStore };
        data.save(updated);
        return json(200, { ok: true, course: storeRows(updated).find(c => c.id === course.id) });
      }
      if (path === '/api/lesson') {
        const packs = demoPacks(), pack = packs.find(x => x.id === body.pack);
        requireValue(pack, 'bad pack');
        const old = p.lessons?.[pack.id] ?? { position: 0, studied: 0 };
        requireValue(body.done === true || body.restart === true ||
          (Number.isInteger(body.position) && body.position >= 0 && body.position <= pack.items.length));
        const lesson = { position: body.done || body.restart ? 0 : body.position,
          studied: (old.studied ?? 0) + (body.done === true ? 1 : 0), last: new Date().toISOString() };
        const updated = { ...p, currentPack: pack.id, lessons: { ...p.lessons, [pack.id]: lesson } };
        data.save(updated);
        const c = catalog(packs, updated);
        const row = c.packs.find(x => x.id === pack.id) ?? c.courses.flatMap(c => c.lessons).find(x => x.pack === pack.id);
        return json(200, { ok: true, pack: row });
      }
      if (path === '/api/typing') {
        const result = recordTyping(p, body, known);
        if (result.changed) data.save(result.progress);
        return json(200, { today: result.result });
      }
      if (path === '/api/session') {
        const updated = setSession(p, body, known);
        data.save(updated);
        return json(200, { today: stats(updated) });
      }
    }
    throw new APIError('not found', 404);
  } catch (e) {
    if (e instanceof APIError) return json(e.status, { error: e.message });
    // Not the request: what was kept no longer reads. Start the course again
    // (only this visitor's progress) and answer from there, once.
    reset();
    open();
    return again ? route(method, target, text, false) : json(500, { error: 'internal' });
  }
}

(globalThis as any).heyaEnglish = { route, reset };
