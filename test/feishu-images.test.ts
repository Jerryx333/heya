import { inflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync, crc32 } from 'node:zlib';
import { thumbnail } from '../src/feishu/crop.ts';
import { larkCli } from '../src/feishu/lark.ts';
import { feishuCli } from '../src/feishu/cli.ts';
import { setPause } from '../src/feishu/state.ts';
import { checkImages, prepareImages } from '../src/feishu/images.ts';
import { IMAGE_LIMIT } from '../src/store/images.ts';
import { askPrompt, judgePrompt, loopPrompt, parseRevision, parseVerdict } from '../src/feishu/judge.ts';
import { CHAT, GEMA, config, fixture } from './feishu-fixture.ts';

function pngChunk(name: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(name), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), chunk.length - 4);
  return chunk;
}

function png(width = 120, height = 100, shade = 255) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3, shade);
  row[0] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), pngChunk('IEND', Buffer.alloc(0))]);
}

function directory(t: { after(fn: () => void): void }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'heya-feishu-image-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Feishu judge parses paths and boxes and limits the number of images', () => {
  const fresh = [{ id: 'om_x' }] as Parameters<typeof parseVerdict>[1];
  const box = { path: '/b.png', box: [0, 1, 20, 40] };
  const parsed = parseVerdict(JSON.stringify({ replies: [{ to: 'om_x', kind: 'owner', text: '核对过了',
    images: [null, {}, 5, '/a.png', box, { path: '/invalid.png', box: [0, 0, 0, 3] }, '/c.png', '/d.png', '/e.png'] }] }), fresh);
  assert.deepEqual(parsed?.replies[0]?.images, ['/a.png', box, '/c.png', '/d.png']);
  const fractions = parseVerdict(JSON.stringify({ replies: [{ to: 'om_x', kind: 'owner', text: '核对过了',
    images: [{ path: '/whole.png', box: [0.8, 0.1, 0.15, 0.6] }, { path: '/over.png', box: [0.5, 0, 0.6, 0.1] }] }] }), fresh);
  assert.deepEqual(fractions?.replies[0]?.images, [{ path: '/whole.png', box: [0.8, 0.1, 0.15, 0.6] }]);
  assert.deepEqual(parseRevision('{"text":"x"}'), { text: 'x', basis: '' });
  assert.deepEqual(parseRevision('{"text":"x","images":[]}')?.images, []);
});

test('H5 judge and walkthrough prompts preserve the #1408 prompts with the Heya name', () => {
  const project = { ...config.projects[0]!, loop: 'H5 走查流程', autoSend: true, instructions: 'H5 的 PRD' };
  const message = { id: 'om_x', position: 11, at: '1800000000000', sender: 'ou_peer', name: 'Peer',
    senderType: 'user', type: 'text', content: '新版原型？' };
  const prompts = [judgePrompt(config, project, [], [message]), loopPrompt(config, project, [message],
    { to: message.id, text: '核对新版', basis: 'PRD 1', kind: 'fix', project: true, covers: [message.id], why: '' })];
  assert.deepEqual(prompts.map(prompt => createHash('sha256').update(prompt).digest('hex')), [
    'dd3116b23b94f794e3ed8dc877d6fde28a4c0d918b2e52142a5220dd38d0001f',
    'fba0ce2dbc17487ede92ee14cec6afd71104d0a995fd605587006d2b32cd7976',
  ]);
  const ask = { ...message, id: 'om_a', sender: config.ownerOpenId, content: '改一下' };
  assert.doesNotMatch(askPrompt(config, ask, '改一下', [message], project), /--image|feishu crop/);
  assert.match(askPrompt(config, ask, '改一下', [message], { ...project, protoDir: '/tmp/proto' }), /--image "<文件名>"[\s\S]*heya feishu crop/);
});

test('Feishu lark sends the basename from the image directory', async t => {
  const root = directory(t), fake = join(root, 'lark-cli'), imageDir = join(root, 'image dir');
  mkdirSync(imageDir);
  writeFileSync(fake, String.raw`#!/bin/sh
pwd > call
printf '%s\n' "$@" >> call
printf '{"ok":true}\n'
`, { mode: 0o700 });
  assert.equal((await larkCli(fake).replyImage('om_target', join(imageDir, 'my image.png'), 'key-i1')).ok, true);
  assert.deepEqual(readFileSync(join(imageDir, 'call'), 'utf8').trimEnd().split('\n'),
    [imageDir, 'im', '+messages-reply', '--as', 'bot', '--message-id', 'om_target', '--image', 'my image.png', '--idempotency-key', 'key-i1']);
});

test('Feishu checks headers, size, path containment and secret filenames', t => {
  const root = directory(t), trusted = join(root, 'trusted');
  mkdirSync(trusted);
  const good = join(trusted, 'good.png'), outside = join(root, 'out.png'), link = join(trusted, 'link.png');
  const text = join(trusted, 'fake.png'), empty = join(trusted, 'empty.png'), large = join(trusted, 'large.png');
  const secret = 'ghp_' + 'X'.repeat(36);
  const sensitive = join(trusted, secret + '.png');
  writeFileSync(good, png());
  writeFileSync(outside, png());
  symlinkSync(outside, link);
  writeFileSync(text, 'hello');
  writeFileSync(empty, '');
  writeFileSync(large, Buffer.alloc(IMAGE_LIMIT + 1));
  writeFileSync(sensitive, png());
  const checked = checkImages([good], [trusted]);
  assert.equal(checked.images[0]?.type, 'png');
  assert.match(checked.images[0]!.sha256, /^[a-f0-9]{64}$/);
  for (const path of [outside, trusted + '/../out.png', link, text, empty, large, sensitive, trusted, 'good.png']) {
    const result = checkImages([path], [trusted]);
    assert.equal(result.images.length, 0, JSON.stringify(result));
    assert.equal(result.rejected.length, 1);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test('Feishu auto reply sends the text and sequential images, and holds an invalid image for review', async t => {
  const root = directory(t), good = join(root, 'good.png'), other = join(root, 'other.png');
  writeFileSync(good, png());
  writeFileSync(other, png(60, 60));
  const f = fixture(t, { autoSend: true, protoDir: root });
  await f.round();
  const to = f.say(GEMA, '新版原型这里有没有删除按钮？');
  f.verdicts[to] = { kind: 'fact', text: '新版有删除按钮。', images: [good, other] };
  await f.round();
  assert.deepEqual(f.sentImages, [good, other].map((path, index) => ({ to, path, key: f.sent[0]!.key + '-i' + (index + 1), afterTexts: 1 })));
  assert.deepEqual((f.log().find(row => row.event === 'sent')?.images as { result: string }[]).map(image => image.result), ['sent', 'sent']);

  const next = f.say(GEMA, '另一页呢？');
  f.verdicts[next] = { kind: 'fact', text: '另一页也有。', images: [join(root, 'missing.png')] };
  await f.round();
  assert.equal(f.sent.length, 1);
  const card = f.cards()[0]!;
  assert.match(f.store.approvalMessage(card.approvalId)!, /missing\.png.*无法读取图片/);
  assert.equal(f.log().some(row => row.event === 'image-rejected'), true);
});

test('Feishu sends no image after a text failure and continues after an image failure', async t => {
  const root = directory(t), first = join(root, 'first.png'), second = join(root, 'second.png');
  writeFileSync(first, png());
  writeFileSync(second, png(20, 20));
  const f = fixture(t, { autoSend: true, protoDir: root });
  await f.round();
  const reply = f.lark.reply;
  f.lark.reply = async () => ({ ok: false, error: 'fake failure' });
  const failed = f.say(GEMA, '第一条问题？');
  f.verdicts[failed] = { kind: 'fact', text: '见图。', images: [first, second] };
  await f.round();
  assert.equal(f.sentImages.length, 0);
  assert.equal((f.log().find(row => row.event === 'send-failed')?.images as { result: string }[])[0]?.result, 'skipped');

  f.lark.reply = reply;
  const replyImage = f.lark.replyImage;
  f.lark.replyImage = async (to, path, key) => path === first ? { ok: false, error: 'fake failure' } : replyImage(to, path, key);
  const next = f.say(GEMA, '第二条问题？');
  f.verdicts[next] = { kind: 'fact', text: '见图。', images: [first, second] };
  await f.round();
  assert.deepEqual(f.sentImages.map(image => image.path), [second]);
  assert.equal(f.log().some(row => row.event === 'image-send-failed' && row.path === first), true);
});

test('Feishu approval binds image bytes and revision can add, preserve or remove images', async t => {
  const root = directory(t), good = join(root, 'good.png'), other = join(root, 'other.png');
  writeFileSync(good, png());
  writeFileSync(other, png(90, 60));
  const f = fixture(t, { protoDir: root });
  await f.round();
  const to = f.say(GEMA, '请确认原型？');
  f.verdicts[to] = { kind: 'owner', text: '请确认。', images: [good] };
  await f.round();
  let card = f.cards()[0]!;
  assert.match(f.store.approvalMessage(card.approvalId)!, new RegExp(card.images![0]!.sha256.slice(0, 12)));
  f.setRevision('附两张图。', [good, other]);
  f.decide('reject', '多附一张');
  await f.round();
  const oldId = card.approvalId;
  card = f.cards()[0]!;
  assert.notEqual(card.approvalId, oldId);
  assert.equal(card.revision, 1);
  assert.deepEqual(card.images?.map(image => image.path), [good, other]);
  f.setRevision('请看附图。');
  f.decide('reject', '换个说法');
  await f.round();
  assert.deepEqual(f.cards()[0]?.images, card.images);
  f.decide('approve');
  await f.round();
  assert.equal(f.sent[0]?.text, '请看附图。');
  assert.deepEqual(f.sentImages.map(image => image.path), [good, other]);

  const next = f.say(GEMA, '那另一页呢？');
  f.verdicts[next] = { kind: 'owner', text: '也有图。', images: [good] };
  await f.round();
  writeFileSync(good, png(60, 60));
  f.decide('approve');
  await f.round();
  assert.equal(f.sent.length, 1);
  assert.ok(f.log().some(row => row.event === 'voided' && String(row.why).includes('附图已变化')));

  const last = f.say(GEMA, '最后一张呢？');
  f.verdicts[last] = { kind: 'owner', text: '见图。', images: [other] };
  await f.round();
  f.setRevision('已核对。', []);
  f.decide('reject', '不附图');
  await f.round();
  assert.deepEqual(f.cards()[0]?.images, []);
  f.decide('approve');
  await f.round();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sentImages.length, 2);
});

test('Feishu guard supports local image replies, logs checked images and holds other media', async t => {
  const root = directory(t), other = directory(t);
  writeFileSync(join(root, 'local.png'), png());
  writeFileSync(join(other, 'local.png'), png());
  const f = fixture(t, { projects: [{ ...config.projects[0]!, autoSend: true, cwd: root }],
    askChats: [{ chatId: 'oc_ask', cwd: root }] });
  const to = f.say(GEMA, '这个能确认吗？'), ask = f.say(GEMA, '也看这个', undefined, undefined, 'oc_ask');
  const check = f.watcher.hookDeps().feishuSend;
  const reply = (id = to, path = 'local.png') => `lark-cli im +messages-reply --as bot --message-id ${id} --image ${path}`;
  const call = (cmd: string, cwd = root) => check(cmd, 'task:1', new AbortController().signal, { cwd });
  assert.equal((await call(reply()))?.ok, true);
  assert.equal((f.log().find(row => row.event === 'guard')?.images as { path: string }[])[0]?.path, join(root, 'local.png'));
  for (const [cmd, cwd] of [[reply(ask), root], [reply(), other], [reply(to, 'img_remote'), root],
    [reply(to, 'https://example.invalid/file.png'), root], [`cd '${root}' && ${reply()}`, root],
    [`lark-cli im +messages-send --as bot --chat-id ${CHAT} --image local.png`, root]] as const) {
    assert.equal((await call(cmd, cwd))?.ok, false, cmd);
  }
  setPause(f.home, true, 'test', f.clock());
  assert.equal((await call(reply()))?.ok, false);
});

// The RGBA (or RGB) of one pixel of an 8-bit PNG, rows from the top.
function pixel(data: Buffer, x: number, y: number): number[] {
  const width = data.readUInt32BE(16), color = data[25], bpp = color === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let at = 8; at < data.length;) {
    const length = data.readUInt32BE(at), name = data.toString('latin1', at + 4, at + 8);
    if (name === 'IDAT') parts.push(data.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * bpp, rows: Buffer[] = [];
  for (let row = 0; row <= y; row++) {
    const filter = raw[row * (stride + 1)]!, line = Buffer.from(raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1))), up = rows[row - 1];
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0, b = up ? up[i]! : 0, c = up && i >= bpp ? up[i - bpp]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[i] = (line[i]! + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!) & 255;
    }
    rows.push(line);
  }
  return [...rows[y]!.subarray(x * bpp, x * bpp + bpp)];
}

test('Feishu crop CLI marks the box on the whole picture by default, cuts with --local, and falls back to the original if it fails', async t => {
  const root = directory(t), input = join(root, 'prototype.png'), output = join(root, 'marked.png'), local = join(root, 'cropped.png');
  writeFileSync(input, png());
  if (process.platform === 'darwin') {
    const printed: string[] = [], errors: string[] = [];
    // 老板 11-27「回复的图要回复整张图」: the whole 120×100 picture, box at x 10–40, y 20–30 from the top.
    assert.equal(await feishuCli(root, ['crop', input, '--box', '10,20,30,10', '--out', output], {}, s => printed.push(s), s => errors.push(s)), 0, errors.join('\n'));
    assert.deepEqual(printed, [output]);
    const data = readFileSync(output);
    assert.equal(checkImages([output], [root]).images[0]?.type, 'png');
    assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [120, 100]);
    const red = (rgba: number[]) => rgba[0]! > 200 && rgba[1]! < 60 && rgba[2]! < 60;
    assert.ok(red(pixel(data, 11, 21)), 'the box is drawn where it was asked, rows counted from the top');
    assert.ok(!red(pixel(data, 11, 78)), 'not mirrored to the bottom');
    assert.ok(!red(pixel(data, 80, 60)), 'the rest of the picture is untouched');
    // Fractions of the picture give the same box.
    const fraction = join(root, 'fraction.png');
    assert.equal(await feishuCli(root, ['crop', input, '--box', '0.0833,0.2,0.25,0.1', '--out', fraction], {}, () => {}, s => errors.push(s)), 0, errors.join('\n'));
    assert.ok(red(pixel(readFileSync(fraction), 11, 21)));
    // --local still cuts out the area with a margin.
    assert.equal(await feishuCli(root, ['crop', input, '--box', '-3,10,23,15', '--local', '--out', local], {}, () => {}, s => errors.push(s)), 0, errors.join('\n'));
    const cut = readFileSync(local);
    assert.deepEqual([cut.readUInt32BE(16), cut.readUInt32BE(20)], [60, 65]);
    const large = join(root, 'large.png');
    writeFileSync(large, png(800, 500));
    await thumbnail(large, root, file => {
      const preview = readFileSync(file);
      assert.deepEqual([preview.readUInt32BE(16), preview.readUInt32BE(20)], [480, 300]);
    });
  }
  const events: Record<string, unknown>[] = [];
  const prepared = await prepareImages([{ path: input, box: [0, 1, 50, 50] }], [root], root, event => events.push(event),
    async () => { throw new Error('mock failure'); });
  assert.equal(prepared.images[0]?.path, input);
  assert.equal(events[0]?.event, 'image-crop-failed');
});
