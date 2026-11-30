// Prints the pairing string for an already-running dev server's heya home and
// waits for the owner's y, the way `heya app pair --local` does without a
// fingerprint, so a test reads the string from this helper's stdout against the
// same store.
import { join } from 'node:path';
import { pairDevice } from '../../../../../src/app/cli.ts';
import { Store } from '../../../../../src/store/index.ts';

const [home, url] = process.argv.slice(2);
if (!home || !url) {
  console.error('usage: pair-helper.ts <heya home> <url>');
  process.exit(2);
}
const store = new Store(join(home, 'heya.db'));
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => controller.abort());
const code = await pairDevice(store, {
  url,
  input: process.stdin,
  output: process.stdout,
  signal: controller.signal,
});
store.close();
process.exit(code);
