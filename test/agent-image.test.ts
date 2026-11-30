import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { DiscordChannel, type DiscordFile } from '../src/channels/discord/index.ts';
import { PermanentSendError } from '../src/channels/types.ts';
import { deliver } from '../src/outbox/index.ts';
import { imageType, Store } from '../src/store/index.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const cli = fileURLToPath(new URL('../bin/heya', import.meta.url));
const OWNER = '111', HOME = '999', OTHER = '555';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

function fixture(t: TestContext) {
  // Keep Unix socket paths short on macOS, independently of its long TMPDIR.
  const root = mkdtempSync('/tmp/heya-image-');
  const home = join(root, 'home');
  mkdirSync(home);
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const token = generateAgentToken();
  store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: home, tokenHash: hashAgentToken(token) });
  let outlet = `channel:${HOME}`;
  const logs: string[] = [];
  const server = new AgentHookServer({ store, ownerUserId: OWNER, homeChannelId: HOME, guard: buildGuard({}, [], 60_000),
    now: () => Date.now(), log: line => logs.push(line), destination: () => outlet });
  let listener: Awaited<ReturnType<typeof listenHookSocket>> | undefined;
  t.after(() => listener?.close().catch(() => {}));
  const listen = async () => { listener = await listenHookSocket(home, () => {}, server.handle); };
  const file = (name: string, content: Buffer | string) => { const path = join(root, name); writeFileSync(path, content); return path; };
  const send = (args: string[], env: Record<string, string> = { HEYA_AGENT_TOKEN: token }) => new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(cli, ['send-image', ...args], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, HEYA_HOME: home, ...env } });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  return { root, home, store, token, logs, listen, file, send, setOutlet: (to: string) => { outlet = to; } };
}

test('imageType reads the header, not the name; rejects non-images, oversize and non-files', t => {
  const root = mkdtempSync('/tmp/heya-image-type-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name: string, content: Buffer | string) => { const path = join(root, name); writeFileSync(path, content); return path; };
  assert.equal(imageType(write('a.txt', PNG)), 'png');
  assert.equal(imageType(write('b', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))), 'jpg');
  assert.equal(imageType(write('c', 'GIF89a......')), 'gif');
  assert.equal(imageType(write('d', 'RIFF\0\0\0\0WEBPVP8 ')), 'webp');
  assert.throws(() => imageType(write('e.png', 'not an image')), /^Error: Not a PNG/);
  assert.throws(() => imageType(write('f.png', Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]))), /larger than 8 MiB/);
  assert.throws(() => imageType(root), /not a regular file/);
  assert.throws(() => imageType(join(root, 'missing.png')), /^Error: Image unreadable$/);
});

test('send-image queues a private copy for the owner outlet; refuses other outlets and bad files without echoing paths', async t => {
  const f = fixture(t);
  await f.listen();
  const image = f.file('qr.png', PNG);
  const ok = await f.send([image, '小红书登录二维码']);
  assert.equal(ok.code, 0, ok.stderr);
  const queued = JSON.parse(ok.stdout) as { queued: boolean; id: number };
  assert.equal(queued.queued, true);
  const [row] = f.store.due(Date.now());
  assert.equal(row.id, queued.id);
  assert.equal(row.to, `channel:${HOME}`);
  assert.equal(row.content, '小红书登录二维码');
  assert.equal(row.files!.length, 1);
  const copy = row.files![0];
  assert.equal(copy.name, 'image.png');
  assert.equal(dirname(copy.path), f.store.attachmentsDir);
  assert.equal(statSync(f.store.attachmentsDir).mode & 0o777, 0o700);
  assert.equal(statSync(copy.path).mode & 0o777, 0o600);
  rmSync(image);
  assert.ok(existsSync(copy.path), 'the copy does not depend on the original');

  f.setOutlet(OWNER);
  assert.equal((await f.send([f.file('dm.png', PNG)])).code, 0, 'the owner DM is fine too');
  f.setOutlet(`channel:${OTHER}`);
  const refused = await f.send([f.file('x.png', PNG)]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /不是用户私聊或用户频道/);
  f.setOutlet(`channel:${HOME}`);
  const text = f.file('secret-name.png', 'hello');
  const bad = await f.send([text]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /只能发 PNG/);
  assert.ok(!bad.stderr.includes('secret-name'));
  const link = join(f.root, 'dir-link.png');
  symlinkSync(f.root, link);
  assert.match((await f.send([link])).stderr, /不是普通文件/);
  assert.match((await f.send([f.file('y.png', PNG), 'x'.repeat(1001)])).stderr, /说明超过 1000 字/);
  assert.equal(readdirSync(f.store.attachmentsDir).length, 2, 'refused images leave no copy');

  const noToken = await f.send([f.file('z.png', PNG)], {});
  assert.equal(noToken.code, 1);
  assert.match(noToken.stderr, /only available inside a heya agent session/);
  const wrongToken = await f.send([f.file('z.png', PNG)], { HEYA_AGENT_TOKEN: 'f'.repeat(64) });
  assert.equal(wrongToken.code, 1);
  assert.ok(!f.logs.some(line => line.includes(f.token)));
});

test('send-image reports an unreachable daemon', async t => {
  const f = fixture(t);
  const result = await f.send([f.file('qr.png', PNG)]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /daemon 没有响应/);
});

test('Discord uploads the copy to the owner DM or home channel only; a missing file fails permanently', async t => {
  const f = fixture(t);
  const client = new FakeDiscord(), uploads: { to: string; content: string; files?: DiscordFile[] }[] = [];
  client.sendDM = async (_id, content, _buttons, files) => { uploads.push({ to: 'dm', content, ...(files ? { files } : {}) }); return { id: 'm1' }; };
  client.sendChannel = async (id, content, _buttons, files) => { uploads.push({ to: id, content, ...(files ? { files } : {}) }); return { id: 'm2' }; };
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: OWNER, allowedChannelIds: [HOME, OTHER], homeChannelId: HOME }, client, () => {});
  t.after(() => channel.close());
  f.store.enqueueImage('agent-image:a', `channel:${HOME}`, f.file('a.png', PNG), '');
  await deliver(f.store, channel, 1);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].to, HOME);
  assert.equal(uploads[0].content, '');
  assert.equal(uploads[0].files![0].name, 'image.png');
  assert.equal(dirname(uploads[0].files![0].attachment), f.store.attachmentsDir);
  assert.equal(f.store.list()[0].status, 'sent');
  const message = { to: `channel:${OTHER}`, content: '', replyTo: 'x', chunk: 0, chunks: 1, files: [{ path: uploads[0].files![0].attachment, name: 'image.png' }] };
  await assert.rejects(channel.send(message), (error: Error) => error instanceof PermanentSendError && /Images require/.test(error.message));
  await assert.rejects(channel.send({ ...message, to: OWNER, files: [{ path: join(f.store.attachmentsDir, 'gone.png'), name: 'image.png' }] }),
    (error: Error) => error instanceof PermanentSendError && /missing/.test(error.message));
  assert.equal(uploads.length, 1);
});

test('cleanup deletes attachments with their outbox rows and sweeps day-old orphans only', t => {
  const f = fixture(t);
  f.store.enqueueImage('agent-image:old', OWNER, f.file('a.png', PNG), 'old', Date.now() - 100 * 86_400_000);
  f.store.enqueueImage('agent-image:new', OWNER, f.file('b.png', PNG), 'new');
  f.store.db.prepare("UPDATE outbox SET status='sent'").run();
  const row = f.store.db.prepare("SELECT attachments FROM outbox WHERE sourceReplyId='agent-image:old'").get() as { attachments: string };
  const [oldFile] = JSON.parse(row.attachments) as { path: string }[];
  const orphan = join(f.store.attachmentsDir, 'orphan.png'), fresh = join(f.store.attachmentsDir, 'fresh.png');
  writeFileSync(orphan, PNG); writeFileSync(fresh, PNG);
  const twoDaysAgo = (Date.now() - 2 * 86_400_000) / 1000;
  utimesSync(orphan, twoDaysAgo, twoDaysAgo);
  f.store.cleanup(Date.now(), new Date().toISOString().slice(0, 10));
  assert.equal(existsSync(oldFile.path), false, 'cleaned row: file gone');
  assert.equal(existsSync(orphan), false, 'day-old orphan swept');
  assert.equal(existsSync(fresh), true, 'a fresh file may be mid-enqueue');
  assert.equal(readdirSync(f.store.attachmentsDir).length, 2, 'the new row keeps its file');
});
