import { relative } from 'node:path';

export type GateFailure = { name: string; testFile?: string; unit?: string; whole?: boolean };

const tapResult = /^( *)not ok \d+ - (.*)$/;

export function tapFailures(output: string, root: string): GateFailure[] {
  const lines = output.split(/\r?\n/);
  if (!lines.some(line => /^# fail [1-9]\d*$/.test(line))) return [];
  const parents: string[] = [];
  const failures: GateFailure[] = [];
  const failedDepths = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const subtest = /^( *)# Subtest: (.*)$/.exec(line);
    if (subtest) {
      const depth = Math.floor(subtest[1].length / 4);
      parents.length = depth;
      for (const failed of failedDepths) if (failed > depth) failedDepths.delete(failed);
      parents.push(subtest[2]);
    }
    const match = tapResult.exec(line);
    if (!match) continue;
    const depth = Math.floor(match[1].length / 4);
    let location: string | undefined, failureType: string | undefined;
    let processExit = false;
    if (lines[index + 1] === match[1] + '  ---') {
      for (let i = index + 2; i < lines.length && lines[i] !== match[1] + '  ...'; i++) {
        location ??= /^ +location: '(.*):\d+:\d+'$/.exec(lines[i])?.[1];
        processExit ||= /^ +(?:exitCode|signal):/.test(lines[i]);
        failureType ??= /^ +failureType: '?([\w]+)'?$/.exec(lines[i])?.[1];
      }
    }
    if (failureType === 'subtestsFailed' && failedDepths.has(depth + 1)) {
      failedDepths.add(depth);
      continue;
    }
    const file = location ?? match[2];
    const testFile = file.startsWith('/') ? relative(root, file) : file;
    if (!/^test\/[^\r\n]+\.test\.ts$/.test(testFile) || testFile.split('/').includes('..')) return [];
    const whole = !location || (depth === 0 && processExit && (match[2] === testFile || match[2] === location));
    const title = whole ? '测试文件退出失败' : [...parents.slice(0, depth), match[2]].join(' > ');
    failures.push({ name: `${testFile} · ${title}`, testFile, ...(whole ? { unit: testFile, whole: true } : {}) });
    failedDepths.add(depth);
  }
  return failures;
}

export function diagnosticFailures(output: string, root: string, go: boolean): GateFailure[] {
  const lines = output.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/);
  if (!go && lines.some(line => /^(?:Node\.js v\d|file:\/\/|(?:\w+)?Error:|\s+at .+:\d+:\d+\)?\s*$)/.test(line))) {
    return [{ name: '诊断门槛崩溃', whole: true }];
  }
  const failures: GateFailure[] = [];
  let pkg = '';
  for (const raw of lines) {
    const line = raw.replaceAll(root + '/', '')
      .replace(/\(\d+,\d+\)(?=\s*:)/g, '').replace(/:\d+(?::\d+)?(?=:\s)/g, '')
      .trim().replace(/\s+/g, ' ');
    if (go && /^# \S+/.test(line)) pkg = line.slice(2);
    else if (go && /^(?:\S+\.go:|--- FAIL:|panic:|fatal error:|go: (?!downloading ))/.test(line)) {
      const diagnostic = line.replace(/ \([\d.]+s\)$/, '');
      failures.push({ name: pkg && line.includes('.go:') ? `${pkg} · ${diagnostic}` : diagnostic });
    } else if (!go && (/(?:^|: )error TS\d+:/.test(line)
      || /^\S+\.[\w]+(?:\s*:| uses |[：])/.test(line)
      || /^(?:✗ |settings: |relay-boundary: |apps\/(?:desktop|ios)\/docs\/feature-map\.md |[\w.-]+ (?:缺有效基线|基线不得调高或新增|\d+ 字，超过基线))/.test(line))) {
      failures.push({ name: line });
    }
  }
  return failures;
}

export function goTestFailures(output: string, root: string): GateFailure[] {
  const packages = new Map<string, { tests: string[]; crash: boolean; failed?: boolean; build?: string }>();
  const builds = new Map<string, string>();
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    let event: {
      Action: string; Package?: string; ImportPath?: string; Test?: string; Output?: string; FailedBuild?: string;
    };
    try { event = JSON.parse(line); } catch { return []; }
    if (typeof event?.Action !== 'string') return [];
    if (event.Action === 'build-output' && event.ImportPath) {
      builds.set(event.ImportPath, (builds.get(event.ImportPath) ?? '') + (event.Output ?? ''));
    }
    if (!event.Package) continue;
    const pkg = packages.get(event.Package) ?? { tests: [], crash: false };
    packages.set(event.Package, pkg);
    if (event.Action === 'fail' && event.Test) pkg.tests.push(event.Test);
    if (event.Action === 'output' && /^(panic:|fatal error:|\s*TestMain returned)/m.test(event.Output ?? '')) pkg.crash = true;
    if (!event.Test && ['pass', 'skip', 'fail'].includes(event.Action)) {
      pkg.failed = event.Action === 'fail';
      pkg.build = event.FailedBuild;
    }
  }
  if ([...packages.values()].some(pkg => pkg.failed === undefined)) return [];
  return [...packages].flatMap(([unit, pkg]) => {
    if (!pkg.failed) return [];
    if (pkg.build || pkg.crash || !pkg.tests.length) {
      const diagnostics = diagnosticFailures(builds.get(pkg.build ?? unit) ?? '', root, true);
      return [{ unit, whole: true, name: `${unit} · ${diagnostics.map(({ name }) => name).join('；') || 'Go 包整体失败'}` }];
    }
    return pkg.tests.map(name => ({ unit, name: `${unit} · ${name}` }));
  });
}
