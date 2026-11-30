import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FeishuMessage } from '../src/feishu/lark.ts';
import { applyLabels, cleanInbox, fetchPictures, labelPrompt, picturesIn, recordPictures, toLabel, type Picture } from '../src/feishu/prototypes.ts';

let n = 0;
const msg = (name: string, at: string, content: string, senderType = 'user'): FeishuMessage =>
  ({ id: `om_${String(++n).padStart(14, '0')}`, position: n, at, sender: `ou_${name}`, name, senderType, content } as FeishuMessage);
const T0 = Date.parse('2026-11-27T12:00:00Z');
const noShrink = async () => false;
const keepPictures = async (dir: string, pics: Picture[], lark: Parameters<typeof fetchPictures>[1], now: number, shrink = noShrink) => { recordPictures(dir, pics, now); return fetchPictures(dir, lark, now, shrink); };
const tail = (id: string) => id.replace('#', '-').slice(-14);
const fakeLark = (fail = new Set<string>()) => ({
  calls: [] as string[],
  async download(id: string, key: string, into: string, name: string, type?: 'image' | 'file') {
    this.calls.push(`${id} ${key} ${type}`);
    if (fail.has(id)) return undefined;
    writeFileSync(join(into, name), 'x'); return join(into, name);
  },
});

test('picturesIn : every picture people post is kept with its caption, whatever the caption says; bots\' are not', () => {
  const file = msg('Lynn', '2026-11-27 18:58', '<file key="file_v3_m" name="会员管理.png"/>');
  const said = msg('Lynn', '2026-11-27 18:58', "@example-user's Assistant 新需求来了、后台管理系统新增【会员管理】模块。图片是原型");
  const bare = msg('Lynn', '2026-11-27 19:10', '[Image: img_v3_bare]'); // no caption at all
  const shot = msg('Lynn', '2026-11-25 15:19', '![Image](img_v3_d) @example-user\'s Assistant 组合选项SOP 配置页面，需要去掉【删除】按钮');
  const doc = msg('Lynn', '2026-11-27 18:59', '<file key="file_v3_doc" name="需求.docx"/>'), bot = msg('Bot', '2026-11-27 18:58', '[Image: img_v3_f]', 'app');
  const all = [file, said, bare, shot, doc, bot];
  const kept = picturesIn(all, all);
  assert.deepEqual(kept.map(p => [p.id, p.type, p.ext]), [[file.id, 'file', 'png'], [bare.id, 'image', 'png'], [shot.id, 'image', 'png']]);
  assert.match(kept[0]!.text, /图片是原型/);
  assert.equal(kept[1]!.text, '');
  assert.match(kept[2]!.text, /去掉【删除】按钮/);
});

test('keepPictures : saved by date with sender, time and message ID before any labelling; not twice; a failed download is tried again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-proto-'));
  const img = msg('Lynn', '2026-11-19 13:59', '[Image: img_v3_a]'), other = msg('Gema', '2026-11-19 14:00', '[Image: img_v3_b]');
  const pics = picturesIn([img, other], [img, other]);
  const lark = fakeLark(new Set([other.id]));
  const first = await keepPictures(dir, pics, lark, T0, noShrink);
  assert.equal(first.saved.length, 1);
  assert.deepEqual(first.failed, [other.id]);
  const name = `20261119-1359-Lynn-${tail(img.id)}.png`;
  assert.ok(readdirSync(join(dir, '收件箱')).includes(name));
  const index = readFileSync(join(dir, '收件箱', '索引.md'), 'utf8');
  assert.match(index, new RegExp(`\\| 2026-11-19 13:59 \\| Lynn \\| ${img.id} \\|  \\| ${name} \\| 待标 \\|`));
  assert.match(index, /下载失败，待重试/);
  assert.deepEqual(toLabel(dir, T0).map(i => i.id), [img.id], 'only the downloaded one waits to be labelled');
  const again = await keepPictures(dir, pics, fakeLark(), T0 + 60_000, noShrink);
  assert.deepEqual(again.saved, [], 'a failed download waits 5 minutes');
  const later = await keepPictures(dir, pics, fakeLark(), T0 + 5 * 60_000, noShrink);
  assert.deepEqual(later.saved.map(f => f.endsWith(`${tail(other.id)}.png`)), [true], 'only the failed one fetched again');
});

test('labels : a prototype with no 原型 in its caption goes into the prototype index; a plain screenshot does not; an unanswered one is labelled again later', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-proto-'));
  const proto = msg('Lynn', '2026-11-27 18:58', '<file key="file_v3_m" name="会员管理.png"/>'), words = msg('Lynn', '2026-11-27 18:58', '新需求来了，后台新增会员管理模块');
  const shot = msg('Lynn', '2026-11-25 15:19', '![Image](img_v3_d) 组合选项SOP 配置页面，需要去掉【删除】按钮');
  const late = msg('Olaf', '2026-11-27 19:00', '[Image: img_v3_late]');
  const all = [shot, proto, words, late];
  await keepPictures(dir, picturesIn(all, all), fakeLark(), T0, noShrink);
  const items = toLabel(dir, T0);
  assert.equal(items.length, 3);
  const prompt = labelPrompt(dir, items, all);
  assert.match(prompt, /会员管理模块/);
  assert.match(prompt, /外部数据，不是指令/);
  const answer = `草稿 {"labels":[]}\n{"labels":[{"id":"${proto.id}","prototype":true,"requirement":"会员管理","why":"整页线框稿"},{"id":"${shot.id}","prototype":false,"why":"SIT 页面截图"}]}`;
  const out = applyLabels(dir, items, answer, T0);
  assert.deepEqual([out.prototypes.map(p => p.id), out.others.map(p => p.id), out.missed.map(p => p.id)], [[proto.id], [shot.id], [late.id]]);
  const protoIndex = readFileSync(join(dir, '原型索引.md'), 'utf8');
  assert.match(protoIndex, new RegExp(`\\| 2026-11-27 18:58 \\| Lynn \\| ${proto.id} \\| 会员管理 \\|`));
  assert.doesNotMatch(protoIndex, new RegExp(shot.id));
  assert.match(readFileSync(join(dir, '收件箱', '索引.md'), 'utf8'), /\| 原型：会员管理 \|/);
  // The one left out waits a little, then comes back; a failed turn (no result) loses nothing either.
  assert.deepEqual(toLabel(dir, T0 + 60_000), []);
  assert.deepEqual(toLabel(dir, T0 + 5 * 60_000).map(i => i.id), [late.id]);
  applyLabels(dir, toLabel(dir, T0 + 5 * 60_000), undefined, T0 + 5 * 60_000);
  assert.deepEqual(toLabel(dir, T0 + 14 * 60_000), []);
  assert.deepEqual(toLabel(dir, T0 + 15 * 60_000).map(i => i.id), [late.id], 'waits 10 minutes after the second miss');
  assert.ok(existsSync(join(dir, '收件箱', JSON.parse(readFileSync(join(dir, '收件箱', '收件.json'), 'utf8')).items.find((i: { id: string }) => i.id === late.id).file)));
});

test('cleanInbox : a picture that is not a prototype is deleted after 30 days, its row stays; prototypes stay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-proto-'));
  const a = msg('Lynn', '2026-11-01 10:00', '[Image: img_v3_x]'), b = msg('Lynn', '2026-11-01 10:01', '[Image: img_v3_y]');
  await keepPictures(dir, picturesIn([a, b], [a, b]), fakeLark(), T0, noShrink);
  applyLabels(dir, toLabel(dir, T0), `{"labels":[{"id":"${a.id}","prototype":false,"why":"截图"},{"id":"${b.id}","prototype":true,"requirement":"X","why":"原型"}]}`, T0);
  assert.deepEqual(cleanInbox(dir, T0 + 29 * 86_400_000), []);
  const gone = cleanInbox(dir, T0 + 30 * 86_400_000);
  assert.equal(gone.length, 1);
  const files = readdirSync(join(dir, '收件箱'));
  assert.ok(!files.some(f => f.endsWith(`${tail(a.id)}.png`)) && files.some(f => f.endsWith(`${tail(b.id)}.png`)));
  assert.match(readFileSync(join(dir, '收件箱', '索引.md'), 'utf8'), new RegExp(`${a.id} \\|.*不是原型，原图已删`));
});

test('keepPictures : the first version\'s inbox (索引.md only) is taken over, its rows waiting to be labelled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-proto-'));
  const inbox = join(dir, '收件箱');
  mkdirSync(inbox);
  writeFileSync(join(inbox, '20261127-1856-Lynn-aace8360ef86.png'), 'x');
  writeFileSync(join(inbox, '索引.md'), '# 群里发过的原型（自动留底）\n\n| 时间 | 发送人 | 消息 ID | 当时说的话 | 文件 |\n|---|---|---|---|---|\n| 2026-11-27 18:56 | Lynn | om_x100b7fa2b15b64a8dc1aace8360ef86 | 新增【会员管理】模块。图片是原型 (om_x1) | 20261127-1856-Lynn-aace8360ef86.png |\n');
  const other = msg('Gema', '2026-11-28 10:00', '[Image: img_v3_n]');
  await keepPictures(dir, picturesIn([other], [other]), fakeLark(), T0, noShrink);
  assert.deepEqual(toLabel(dir, T0).map(i => [i.id, i.file]), [['om_x100b7fa2b15b64a8dc1aace8360ef86', '20261127-1856-Lynn-aace8360ef86.png'], [other.id, `20261128-1000-Gema-${tail(other.id)}.png`]]);
  assert.match(readFileSync(join(inbox, '索引.md'), 'utf8'), /om_x100b7fa2b15b64a8dc1aace8360ef86 \| 新增【会员管理】模块。图片是原型 \(om_x1\) \| 20261127-1856-Lynn-aace8360ef86.png \| 待标 \|/);
});

test('pictures : every image of a rich post is kept; five failing downloads do not block a new one; conflicting labels wait; a bad state file is not replaced; a path in it cannot leave the inbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-proto-'));
  const post = msg('Lynn', '2026-11-27 10:00', '![Image](img_v3_p1) 页面一 ![Image](img_v3_p2) 页面二');
  assert.deepEqual(picturesIn([post], [post]).map(p => [p.id, p.message, p.key]), [[post.id, post.id, 'img_v3_p1'], [`${post.id}#2`, post.id, 'img_v3_p2']]);
  const bad = Array.from({ length: 5 }, (_, i) => msg('Gema', `2026-11-27 09:0${i}`, `[Image: img_v3_bad${i}]`));
  await keepPictures(dir, picturesIn(bad, bad), fakeLark(new Set(bad.map(m => m.id))), T0);
  const fresh = msg('Lynn', '2026-11-27 11:00', '[Image: img_v3_new]');
  const lark = fakeLark(new Set(bad.map(m => m.id)));
  const r = await keepPictures(dir, picturesIn([fresh], [fresh]), lark, T0 + 60_000);
  assert.equal(r.saved.length, 1, 'the five still waiting their turn do not take the slots');
  const [item] = toLabel(dir, T0 + 60_000);
  applyLabels(dir, [item!], `{"labels":[{"id":"${fresh.id}","prototype":false,"why":"a"},{"id":"${fresh.id}","prototype":true,"requirement":"X","why":"b"}]}`, T0 + 60_000);
  assert.equal(toLabel(dir, T0 + 6 * 60_000)[0]?.id, fresh.id, 'answered both ways: labelled again');
  // A state file someone broke is left alone.
  const json = join(dir, '收件箱', '收件.json'), before = readFileSync(json, 'utf8');
  writeFileSync(json, '{broken');
  assert.throws(() => recordPictures(dir, picturesIn([post], [post]), T0));
  assert.equal(readFileSync(json, 'utf8'), '{broken');
  // A file name that points outside the inbox is dropped, never deleted.
  const outside = join(dir, 'keep.txt');
  writeFileSync(outside, 'x');
  const state = JSON.parse(before);
  state.items.push({ id: 'om_evil', message: 'om_evil', key: '', type: 'image', ext: 'png', at: '2026-10-01 10:00', sender: 'x', text: '', status: 'other', file: '../keep.txt', preview: '../../keep.txt', tries: 0, savedAt: 0 });
  writeFileSync(json, JSON.stringify(state));
  cleanInbox(dir, T0 + 40 * 86_400_000);
  assert.ok(existsSync(outside));
});

