import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slimClaude, slimCodex, compressFile, readArchive } from '../src/review/archive.ts';

test('all discard rules and recursive slimming, redaction, original image bytes', () => {
  for (const type of ['api-request-blob','api-request','api-request-shape','attachment','file-history-snapshot','permission-mode','mode','atis-latch','last-prompt','frame-link']) assert.equal(slimClaude({ type }), undefined);
  for (const type of ['token_usage_record','world_state']) assert.equal(slimCodex({ type }), undefined);
  for (const type of ['token_count','item_completed']) assert.equal(slimCodex({ type: 'event_msg', payload: { type } }), undefined);
  assert.equal(slimCodex({ type: 'response_item', payload: { type: 'reasoning' } }), undefined);
  const image = { type: 'input_image', data: '图片😀', signature: 'removed' };
  const secret = 'sk-fakeArchiveSecret123';
  const o = { type: 'user', toolUseResult: { duplicate: true }, nested: [{ signature: 'removed', image, text: secret, url: 'https://example.test/?token=fakeURLToken', auth: 'Authorization: Bearer fakeBearer' }] };
  for (const slim of [slimClaude, slimCodex]) {
    const result = slim(o)!;
    assert.deepEqual((result.nested as any[])[0].image, { type: 'image', omitted_bytes: Buffer.byteLength(JSON.stringify(image)) });
    const json = JSON.stringify(result);
    for (const s of ['toolUseResult','signature',secret,'fakeURLToken','fakeBearer']) assert.ok(!json.includes(s));
    assert.equal(o.nested[0].image, image);
  }
});
test('streaming zstd level 19 roundtrip and byte count', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-review-'));
  try {
    const src = join(dir, 'input'), dst = join(dir, 'output');
    const lines = ['{"f":"fake","o":{"text":"你好😀"}}', '', '{"n":2}'];
    writeFileSync(src, lines.join('\n') + '\n');
    assert.equal(await compressFile(src, dst), statSync(dst).size);
    assert.deepEqual(readArchive(dst), lines);
    writeFileSync(src, ''); await compressFile(src, dst); assert.deepEqual(readArchive(dst), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
