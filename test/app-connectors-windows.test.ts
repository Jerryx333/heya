// Windows connects only WorkBuddy, its China edition: the App's
// version comes from resources/app.asar, its agent-use provider is workbuddy-cn. Offline: a fake install.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { asarVersion } from '../src/setup/tool-cli.ts';
import { writeAppRegistry } from '../src/agents/app-registry.ts';
import { appConnectors } from '../src/agents/connectors.ts';

// An asar archive as Electron writes it: four little-endian sizes, the JSON header, then the files.
function asar(path: string, files: Record<string, string>): void {
  const bodies: Buffer[] = [], entries: Record<string, { size: number; offset: string }> = {};
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    entries[name] = { size: body.length, offset: String(offset) };
    bodies.push(body); offset += body.length;
  }
  const json = Buffer.from(JSON.stringify({ files: entries })), padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0); head.writeUInt32LE(padded + 8, 4); head.writeUInt32LE(padded + 4, 8); head.writeUInt32LE(json.length, 12);
  writeFileSync(path, Buffer.concat([head, json, Buffer.alloc(padded - json.length), ...bodies]));
}

test('the version inside app.asar; a broken archive reads as none', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-asar-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  asar(join(root, 'a.asar'), { 'main.js': 'x', 'package.json': JSON.stringify({ name: 'w', version: '5.11.3' }) });
  assert.equal(asarVersion(join(root, 'a.asar')), '5.11.3');
  writeFileSync(join(root, 'b.asar'), 'not an archive');
  assert.equal(asarVersion(join(root, 'b.asar')), undefined);
  asar(join(root, 'c.asar'), { 'main.js': 'x' });
  assert.equal(asarVersion(join(root, 'c.asar')), undefined);
});

test('on Windows: WorkBuddy only, China edition, read-only on the checked version alone', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-win-apps-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = join(root, 'Programs', 'WorkBuddy', 'resources');
  mkdirSync(install, { recursive: true });
  const url = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
  const probe = (version: string) => {
    asar(join(install, 'app.asar'), { 'package.json': JSON.stringify({ version }) });
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const { appConnectors, appProvider, supportedConnector } = await import(${url('agents/connectors.ts')});
      const { toolReadOnly } = await import(${url('setup/tool-cli.ts')});
      console.log(JSON.stringify({
        supported: appConnectors.filter(supportedConnector).map(c => [c.id, c.label, appProvider(c), c.app.bundle, c.app.model]),
        readOnly: toolReadOnly(appConnectors[0], '') }));
    `], { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: root } });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const checked = probe('5.11.3');
  assert.deepEqual(checked.supported, [['workbuddy', 'WorkBuddy', 'workbuddy-cn', join(root, 'Programs', 'WorkBuddy'), 'deepseek-v4.1-flash']]);
  assert.equal(checked.readOnly, true);
  // Another version dispatches but is never trusted read-only.
  assert.equal(probe('5.12.0').readOnly, false);
});

test('the registry names an App by its agent-use provider', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-registry-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mac = appConnectors[0]!, cn = { ...mac, app: { ...mac.app!, provider: 'workbuddy-cn' } };
  writeAppRegistry(join(root, 'r.json'), '/apps', [cn]);
  const registry = JSON.parse(readFileSync(join(root, 'r.json'), 'utf8'));
  assert.deepEqual(Object.keys(registry.providers), ['workbuddy-cn']);
  assert.deepEqual(registry.providers['workbuddy-cn'].command, ['{python}', '-B', join('/apps', 'scripts', 'provider_bridge.py'), 'workbuddy-cn']);
  assert.deepEqual(registry.profiles, { local: ['workbuddy-cn'] });
  // macOS keeps the id.
  writeAppRegistry(join(root, 'm.json'), '/apps', [mac]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, 'm.json'), 'utf8')).providers), ['workbuddy']);
});
