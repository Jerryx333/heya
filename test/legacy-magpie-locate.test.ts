// src/providers/legacy-magpie.ts config-directory rules, the
// same as magpie's own internal/appdir (0.1.4594): a `.portable` file beside the program
// wins; else a `data` folder beside it, except in a shared folder, where it counts only
// with magpie's files in it and none in ~/.config/magpie; else ~/.config/magpie.
// XDG_CONFIG_HOME is never read. Everything is in a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { besideDir, magpieConfigDir } from '../src/providers/legacy-magpie.ts';

// A throwaway home and program, real paths (/tmp is a link on macOS).
function scratch(t: { after: (fn: () => void) => void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-locate-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const config = join(home, '.config', 'magpie');
  mkdirSync(config, { recursive: true });
  const dir = join(root, 'prog');
  mkdirSync(dir, { recursive: true });
  const program = join(dir, 'magpie');
  writeFileSync(program, '#!/bin/sh\n');
  return { root, home, config, dir, program };
}
// A program inside an App bundle in a folder of the home (shared, like /Applications).
function appIn(folder: string): string {
  const macos = join(folder, 'magpie.app', 'Contents', 'MacOS');
  mkdirSync(macos, { recursive: true });
  writeFileSync(join(macos, 'magpie'), '#!/bin/sh\n');
  return join(macos, 'magpie');
}

test('config dir: with nothing portable it is ~/.config/magpie', t => {
  const s = scratch(t);
  assert.equal(magpieConfigDir(s.home, s.program), s.config);
  assert.equal(magpieConfigDir(s.home), s.config);
});

test('config dir: a .portable file beside the program always makes its data folder the config', t => {
  const s = scratch(t);
  writeFileSync(join(s.config, 'providers.json'), '{"providers":[]}');
  writeFileSync(join(s.dir, '.portable'), '');
  mkdirSync(join(s.dir, 'data'));
  assert.equal(magpieConfigDir(s.home, s.program), join(s.dir, 'data'));
});

test('config dir: any data folder beside a program outside the shared folders is portable, even empty', t => {
  const s = scratch(t);
  writeFileSync(join(s.config, 'providers.json'), '{"providers":[]}');
  mkdirSync(join(s.dir, 'data'));
  assert.equal(magpieConfigDir(s.home, s.program), join(s.dir, 'data'));
});

test('config dir: an empty data folder beside an App in a shared folder is not portable', t => {
  const s = scratch(t);
  const downloads = join(s.home, 'Downloads');
  const program = appIn(downloads);
  assert.equal(besideDir(program), downloads);
  mkdirSync(join(downloads, 'data'));
  writeFileSync(join(downloads, 'data', 'README'), 'not magpie');
  assert.equal(magpieConfigDir(s.home, program), s.config);
});

test('config dir: in a shared folder, a data folder with magpie files counts only while ~/.config/magpie has none', t => {
  const s = scratch(t);
  const downloads = join(s.home, 'Downloads');
  const program = appIn(downloads);
  mkdirSync(join(downloads, 'data'));
  writeFileSync(join(downloads, 'data', 'settings.json'), '{}');
  assert.equal(magpieConfigDir(s.home, program), join(downloads, 'data'));
  writeFileSync(join(s.config, 'providers.json'), '{"providers":[]}');
  assert.equal(magpieConfigDir(s.home, program), s.config);
});

test('config dir: a stray data folder somewhere magpie is not installed is ignored', t => {
  const s = scratch(t);
  mkdirSync(join(s.home, 'Downloads', 'data'), { recursive: true });
  writeFileSync(join(s.home, 'Downloads', 'data', 'providers.json'), '{"providers":[]}');
  assert.equal(magpieConfigDir(s.home, s.program), s.config);
});

test('config dir: a moved config (a link left by `magpie data move`) is followed', t => {
  const s = scratch(t);
  const moved = join(s.root, 'disk', 'magpie', 'config');
  mkdirSync(moved, { recursive: true });
  rmSync(s.config, { recursive: true });
  symlinkSync(moved, s.config);
  assert.equal(magpieConfigDir(s.home, s.program), moved);
});

test('config dir: XDG_CONFIG_HOME is ignored even when the caller set it', t => {
  const s = scratch(t);
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(s.root, 'xdg');
  mkdirSync(join(process.env.XDG_CONFIG_HOME, 'magpie'), { recursive: true });
  writeFileSync(join(process.env.XDG_CONFIG_HOME, 'magpie', 'providers.json'), '{"providers":[]}');
  t.after(() => { if (saved === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved; });
  assert.equal(magpieConfigDir(s.home, s.program), s.config);
});
