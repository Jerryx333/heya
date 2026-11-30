import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { browsers, cacheRoot, dependencies } from './dependencies.mjs';

const verbose = process.argv.includes('--verbose');
const stdio = verbose ? 'inherit' : 'pipe';

function install() {
  mkdirSync(cacheRoot, { recursive: true });
  if (!existsSync(dependencies)) {
    const staging = mkdtempSync(join(cacheRoot, 'install-'));
    try {
      for (const name of ['package.json', 'package-lock.json']) {
        copyFileSync(new URL(name, import.meta.url), join(staging, name));
      }
      try {
        execFileSync('npm', ['ci'], { cwd: staging, stdio });
      } catch (error) {
        throw new Error('npm ci 安装依赖失败，请检查网络后重试。', { cause: error });
      }
      try {
        renameSync(staging, dependencies);
      } catch (error) {
        if (!existsSync(dependencies)) throw error;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  try {
    execFileSync(process.execPath, [join(dependencies, 'node_modules/playwright/cli.js'), 'install', '--only-shell', 'chromium'], {
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || browsers },
      stdio,
    });
  } catch (error) {
    throw new Error('Chromium 下载失败，请检查网络后重试。', { cause: error });
  }
}

try {
  install();
} catch (error) {
  console.error(verbose ? error : error.message);
  process.exitCode = 1;
}
