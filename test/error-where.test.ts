import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { errorWhere, whereSuffix } from '../src/channels/app/error-where.ts';
import { readConfig } from '../src/config/index.ts';

// only the file and line in src/, never anything the error carries.
const src = join(import.meta.dirname, '..', 'src');

test('errorWhere names the first frame in src/ as a repo-relative file and line', () => {
  let error: unknown;
  try { readConfig('/nonexistent/fake-secret-a1'); } catch (caught) { error = caught; }
  assert.match(errorWhere(error)!, /^src\/config\/index\.ts:\d+$/);
  assert.match(whereSuffix(error), /^ at src\/config\/index\.ts:\d+$/);
});

test('errorWhere gives nothing for errors outside src/, non-errors and frames forged in the message', () => {
  assert.equal(errorWhere(new Error('thrown in a test file')), undefined);
  assert.equal(errorWhere('fake-secret-b2'), undefined);
  assert.equal(errorWhere({ stack: `Error\n    at ${src}/config/index.ts:1:1` }), undefined);
  assert.equal(whereSuffix(undefined), '');
  // A message shaped like a frame, with no real frame after it: the message is never read.
  const noFrames = new Error('x'); noFrames.stack = `Error: fake-secret-c3 at ${src}/config/index.ts:9:9`;
  assert.equal(errorWhere(noFrames), undefined);
  // A message carrying a line shaped like a frame of a real file: the real throw site is named.
  let real: unknown;
  try { readConfig(`/nonexistent\n    at ${src}/config/index.ts:1:1`); } catch (caught) { real = caught; }
  const carried = new Error(`fake-secret-e5\n    at ${src}/config/index.ts:1:1`);
  carried.stack = `Error: fake-secret-e5\n    at ${src}/config/index.ts:1:1\n    at ${src}/config/index.ts:42:3`;
  assert.equal(errorWhere(carried), 'src/config/index.ts:42');
  assert.match(errorWhere(real)!, /^src\/config\/index\.ts:\d+$/);
  // A forged frame naming a file that does not exist is skipped even among real frames.
  const forged = new Error('x'); forged.stack = `Error: x\n    at ${src}/fake-secret-d4.ts:1:1\n    at ${src}/config/index.ts:5:2`;
  assert.equal(errorWhere(forged), 'src/config/index.ts:5');
  // Thrown in a file outside src/ and only passed through src/: not named after the caller.
  const outside = new Error('x'); outside.stack = `Error: x\n    at h (${join(src, '..', 'test', 'x.test.ts')}:3:3)\n    at ${src}/channels/app/http.ts:5:5`;
  assert.equal(errorWhere(outside), undefined);
  // Paths that climb out of src/ are not named.
  const climb = new Error('x'); climb.stack = `Error: x\n    at ${src}/../test/error-where.test.ts:1:1`;
  assert.equal(errorWhere(climb), undefined);
  // file:// URLs are read as paths; percent-encoding that does not decode is skipped.
  const url = new Error('x'); url.stack = `Error: x\n    at f (file://${src}/%E0%A4%A.ts:1:1)\n    at g (file://${src}/config/index.ts:7:3)`;
  assert.equal(errorWhere(url), 'src/config/index.ts:7');
});
