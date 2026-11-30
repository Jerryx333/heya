import { tap } from 'node:test/reporters';

export default async function* report(source) {
  const slowest = [];
  async function* measured() {
    for await (const event of source) {
      if ((event.type === 'test:pass' || event.type === 'test:fail')
        && event.data.details?.type === 'test' && !event.data.skip) {
        const { name, file, line, details } = event.data;
        slowest.push({ name, file, line, ms: details.duration_ms });
        slowest.sort((a, b) => b.ms - a.ms);
        slowest.length = Math.min(slowest.length, 10);
      }
      yield event;
    }
  }
  yield* tap(measured());
  yield '# Slowest 10 test cases (milliseconds)\n';
  for (const row of slowest) {
    yield `# ${row.ms.toFixed(3)} ms | ${row.file}:${row.line} | ${row.name.replace(/[\r\n]/g, ' ')}\n`;
  }
}
