// Build configuration and dependency graph only: no engine output, signing, network or real keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadedFiles } from '../scripts/engine.ts';

test('engine entries do not load development-only dependencies', async () => {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const devOnly = new Set<string>(Object.keys(packages).filter(path => packages[path].dev === true));
  const developmentInputs = (await loadedFiles(resolve('.'))).filter(file => {
    const pkg = file.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    return pkg !== undefined && devOnly.has(pkg);
  });
  assert.deepEqual(developmentInputs, []);
});

for (const identity of ['-', 'Developer ID Application: Test']) {
  test(`distribution configuration for signing identity ${identity}`, t => {
    const mac = mkdtempSync(join(tmpdir(), 'heya-dist-config-'));
    t.after(() => rmSync(mac, { recursive: true, force: true }));
    writeFileSync(join(mac, 'mygo.json'), JSON.stringify({ version: '1.0.0', updates: { url: 'stale' } }));
    // Both take updates: an ad-hoc build to come to the Developer ID one.
    writeFileSync(join(mac, 'update.pub'), 'test-public-key\n');
    const url = 'https://example.com/heya', report = 'https://example.com/reports';
    const mirrors = 'cn=https://cn.example.com/dl/heya', nodes = 'cn=https://cn.example.com,intl=https://example.com', reportMirrors = 'cn=https://cn.example.com/reports';
    // build-dist.sh hands the private key only to a notarized Developer ID build.
    const key = identity === '-' ? '' : '/test/update.key';
    execFileSync('bash', ['-c', 'source "$1"; write_dist_config "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9"', '_',
      resolve('apps/desktop/scripts/build-dist.sh'), mac, identity, url, key, report, mirrors, nodes, reportMirrors]);
    const config = JSON.parse(readFileSync(join(mac, 'mygo.json'), 'utf8'));
    assert.deepEqual(config.macos.helperEntitlements, { 'engine/node': 'node.entitlements' });
    const go = readFileSync(join(mac, 'dist_build.go'), 'utf8');
    assert.deepEqual(config.updates, { publicKey: 'test-public-key', url, ...(key ? { privateKey: key } : {}) });
    assert.ok(go.includes(`updateDir = "${url}"`));
    assert.ok(go.includes(`updateMirrors = "${mirrors}"`));
    if (identity === '-') {
      assert.ok(go.includes('credentialsInFile = true'));
      assert.ok(go.includes('keychainPrefix = ""'));
    } else {
      // The keychain, under names no ad-hoc version used (credentials.go).
      assert.ok(go.includes('credentialsInFile = false'));
      assert.ok(go.includes('keychainPrefix = "friend-"'));
    }
    assert.ok(go.includes(`reportURL = "${report}"`));
    assert.ok(go.includes(`reportMirrors = "${reportMirrors}"`));
    assert.ok(go.includes(`cloudNodes = "${nodes}"`));
  });
}

test('distribution plugin preflights allow absent defaults and reject explicit invalid input', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dist-no-plugin-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.ENGLISH_LEARN_DIR;
  for (const script of ['build-dist.sh', 'build-dist-windows.sh']) {
    const args = [`apps/desktop/scripts/${script}`, '--check-plugins'];
    const skipped = spawnSync('bash', args, { env, encoding: 'utf8' });
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, /已跳过英语插件/);
    const invalid = spawnSync('bash', args, { env: { ...env, ENGLISH_LEARN_DIR: join(home, 'missing') }, encoding: 'utf8' });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Node 服务尚未就绪/);
  }
});

test('DMG receives both default agreements and can use versioned external terms', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-dist-agreement-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'), mac = join(repo, 'desktop'), disk = join(root, 'disk'), override = join(root, 'terms');
  mkdirSync(join(mac, 'locales'), { recursive: true });
  mkdirSync(disk);
  mkdirSync(override);
  const desktop = resolve('apps/desktop');
  for (const file of ['agreement.txt', 'agreement.go', 'locales/en.json', 'locales/zh-Hans.json']) {
    cpSync(join(desktop, file), join(mac, file));
  }
  const script = join(desktop, 'scripts/build-dist.sh');
  const run = (command: string) => execFileSync('bash', ['-c', command, '_', script, mac, disk, repo, override]);
  run('source "$1"; write_dmg_agreement "$2" "$3"');
  const check = () => {
    const zh = JSON.parse(readFileSync(join(mac, 'locales/zh-Hans.json'), 'utf8')).agreementText;
    const en = JSON.parse(readFileSync(join(mac, 'locales/en.json'), 'utf8')).agreementText;
    assert.equal(readFileSync(join(disk, '许可协议.txt'), 'utf8'), zh + '\n');
    assert.equal(readFileSync(join(disk, 'License Agreement.txt'), 'utf8'), en + '\n');
  };
  check();
  writeFileSync(join(override, 'zh-Hans.txt'), '测试条款\n\n版本：test-v2\n\n测试正文\n');
  writeFileSync(join(override, 'en.txt'), 'Test terms\n\nVersion: test-v2\n\nTest body\n');
  run('source "$1"; prepare_dist_agreement "$2" "$4" "$5"; write_dmg_agreement "$2" "$3"');
  check();
  assert.match(readFileSync(join(mac, 'agreement.go'), 'utf8'), /const agreementVersion = "test-v2"/);
  assert.match(readFileSync(join(disk, 'License Agreement.txt'), 'utf8'), /Test body/);
});
