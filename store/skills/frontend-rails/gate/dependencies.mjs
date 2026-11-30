import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const cache = process.env.XDG_CACHE_HOME || (process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Caches')
  : join(homedir(), '.cache'));
export const cacheRoot = join(cache, 'frontend-rails', 'gate');
const lock = readFileSync(new URL('./package-lock.json', import.meta.url));
export const dependencies = join(cacheRoot, createHash('sha256').update(lock).digest('hex'));
export const browsers = join(cacheRoot, 'browsers');

export function loadPlaywright() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= browsers;
  const require = createRequire(join(dependencies, 'package.json'));
  try {
    return require('playwright');
  } catch (error) {
    throw new Error('Run node gate/install.mjs from the skill directory to install Playwright.', { cause: error });
  }
}
