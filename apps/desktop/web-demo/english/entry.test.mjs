// Build with build.mjs, then HEYA_ENGLISH_BUNDLE=<bundle> node --test entry.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

test('course catalog, ordered whole lesson, progress, restart and completion persist', async () => {
  const code = readFileSync(process.env.HEYA_ENGLISH_BUNDLE, 'utf8');
  const kept = new Map();
  const localStorage = { getItem: k => kept.get(k), setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
  const boot = () => {
    const page = { localStorage, URL, TextEncoder, crypto: webcrypto };
    runInNewContext(code, page);
    return async (method, path, body) => {
      const answer = await page.heyaEnglish.route(method, path, JSON.stringify(body));
      return { status: answer.status, body: JSON.parse(answer.body) };
    };
  };
  let route = boot();
  let catalog = (await route('GET', '/api/packs')).body;
  assert.equal(catalog.version, 2);
  assert.deepEqual(catalog.courses, []);
  assert.ok(catalog.current);
  assert.equal('allTitle' in catalog, false);
  const pack = catalog.current;
  assert.equal((await route('GET', '/api/practice')).status, 400);
  const all = (await route('GET', `/api/practice?pack=${pack}&from=0&limit=0`)).body.items;
  assert.equal(all.length, catalog.packs[0].count);
  assert.ok(all.length > 1);
  assert.equal((await route('POST', '/api/lesson', { pack, position: 1 })).status, 200);
  route = boot();
  const next = (await route('GET', `/api/practice?pack=${pack}&limit=0`)).body.items;
  assert.deepEqual(next.map(i => i.id), all.slice(1).map(i => i.id));
  const subset = (await route('GET', `/api/practice?pack=${pack}&from=0&limit=1`)).body.items;
  assert.deepEqual(subset.map(i => i.id), [all[0].id]);
  let saved = (await route('POST', '/api/lesson', { pack, done: true })).body.pack;
  assert.equal(saved.position, 0);
  assert.equal(saved.studied, 1);
  await route('POST', '/api/lesson', { pack, position: 1 });
  saved = (await route('POST', '/api/lesson', { pack, restart: true })).body.pack;
  assert.equal(saved.position, 0);
  assert.equal(saved.studied, 1);
  catalog = (await boot()('GET', '/api/packs')).body;
  assert.equal(catalog.packs[0].studied, 1);
  assert.equal(catalog.current, pack);
});

test('store lists two courses, installs, removes and preserves lesson progress offline', { skip: !process.env.HEYA_ENGLISH_BUNDLE }, async () => {
  const code = readFileSync(process.env.HEYA_ENGLISH_BUNDLE, 'utf8');
  const kept = new Map();
  const boot = () => {
    const page = { localStorage: { getItem: k => kept.get(k), setItem: (k,v) => kept.set(k,v), removeItem: k => kept.delete(k) }, URL, TextEncoder, crypto: webcrypto };
    runInNewContext(code, page);
    return async (method,path,body) => {
      const r = await page.heyaEnglish.route(method,path,JSON.stringify(body));
      assert.equal(r.status,200);
      return JSON.parse(r.body);
    };
  };
  let route = boot();
  const store = await route('GET','/api/store');
  assert.equal(store.courses.length,2);
  assert.equal(store.courses[0].installed,0);
  const id = store.courses[0].id;
  await route('POST','/api/store/install',{id});
  let catalog = await route('GET','/api/packs');
  const pack = catalog.courses[0].lessons[0].pack;
  await route('POST','/api/lesson',{pack,position:1});
  await route('POST','/api/store/remove',{id});
  assert.equal((await route('GET','/api/packs')).courses.length,0);
  route=boot();
  assert.equal((await route('GET','/api/store')).courses[0].installed,0);
  await route('POST','/api/store/install',{id});
  catalog=await route('GET','/api/packs');
  assert.equal(catalog.courses[0].lessons[0].position,1);
});
