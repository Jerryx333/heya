import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { personalIssues } from '../src/agent/paragraphs.ts';
import { readPersonal } from '../src/agent/personal.ts';
import { parseConfig } from '../src/config/index.ts';

test('optional persona templates load without issues', () => {
  const directory = fileURLToPath(new URL('../examples/persona/', import.meta.url));
  for (const layer of ['main', 'task', 'task-owner'] as const) {
    const file = readPersonal(layer, directory);
    assert.equal(file.invalid, false, layer);
    assert.ok(file.sections.size > 0, `${layer}.md must contain template sections`);
    assert.deepEqual(personalIssues(layer, file), []);
  }
});

test('Heya multi-AI configuration fragment passes the config parser', () => {
  const path = new URL('../examples/multi-ai/heya.config.fragment.json', import.meta.url);
  const fragment = JSON.parse(readFileSync(path, 'utf8'));
  const config = parseConfig({
    ...fragment,
    model: { provider: 'faux', responses: ['ok'] },
    agent: { seat: 'writer', runtime: 'hc' },
    app: { port: 8790 },
  });
  assert.deepEqual(Object.keys(config.seats ?? {}).sort(), ['drafter', 'free-text', 'reviewer', 'writer']);
  assert.deepEqual(config.seatRoles, {
    write: ['writer'],
    review: ['reviewer'],
    draft: ['free-text', 'drafter'],
  });
});
