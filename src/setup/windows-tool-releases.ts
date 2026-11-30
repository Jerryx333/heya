import { posix } from 'node:path';
import { sha256Pattern, toolVersionPattern, windowsTools, type WindowsTool } from '../platform/windows-tool-bindings.ts';

export type WindowsToolRelease = { version: string; url: string; sha256: string; executable: string; license: string; bash?: string };

export const windowsToolReleases: Record<WindowsTool, WindowsToolRelease> = {
  hc: {
    version: '0.1.22',
    url: 'https://releases.herdr.dev/core/0.1.22/herdr-core-windows-x86_64.zip',
    sha256: '37cae9d6c522e205efcdb55a42d354285f41b8cbb4c6e60fb505b73b151966c9',
    executable: 'herdr-core.exe',
    license: 'Apache-2.0（另附第三方许可）',
  },
  git: {
    version: '2.56.1.windows.1',
    url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/PortableGit-2.56.1-64-bit.7z.exe',
    sha256: '9dd04a608ceb5f6ab32a73709e0ecb159d211da71b697c45ff81f6dd0c6b49c7',
    executable: 'cmd/git.exe',
    bash: 'bin/bash.exe',
    license: 'GPL-2.0-only（各附带组件见包内许可）',
  },
  codex: {
    version: '0.165.0',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.165.0-win32-x64.tgz',
    sha256: '53ebec84d5a380bbb654a796e695576a4dbd2c228ec9bc02982f2013f261969d',
    executable: 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    license: 'Apache-2.0（另附第三方许可）',
  },
  claude: {
    version: '2.1.295',
    url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.295.tgz',
    sha256: 'c5102f48831d2bb2f88a1479f67ae9c097c0726946a8d246428311484c381292',
    executable: 'package/claude.exe',
    license: 'Anthropic 专有许可（包内 LICENSE.md）',
  },
};

export function validateWindowsReleases(releases = windowsToolReleases): void {
  const safeEntry = (entry: string) => /^(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.exe$/i.test(entry)
    && posix.normalize(entry) === entry;
  if (Object.keys(releases).length !== windowsTools.length) throw new Error('Windows 依赖清单工具数量无效');
  for (const tool of windowsTools) {
    const release = releases[tool];
    if (!release || !toolVersionPattern.test(release.version) || !sha256Pattern.test(release.sha256)
      || !safeEntry(release.executable) || !release.license || !/^https:\/\/(?:releases\.herdr\.dev|github\.com|registry\.npmjs\.org)\/[^?#]+$/.test(release.url)
      || (tool === 'git' ? !release.bash || !safeEntry(release.bash) : release.bash !== undefined))
      throw new Error(`Windows 依赖清单无效，工具为 ${tool}`);
  }
}
