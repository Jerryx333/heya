import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Static binding check; native rendering/builds remain separate acceptance gates.
for (const [path, binding] of [
  ['apps/desktop/ui_task_orders.go', /order\.Risk/],
  ['apps/ios/App/Views/TaskOrdersView.swift', /order\.risk/],
] as const) test(`折叠工作单绑定风险字段 ${path}`, () => {
  assert.match(readFileSync(new URL('../' + path, import.meta.url), 'utf8'), binding);
});

test('iOS 工作单摘要接受缺省正文', () => {
  assert.match(readFileSync(new URL('../apps/ios/Core/API/TaskOrder.swift', import.meta.url), 'utf8'), /let body: String\?/);
});

test('两端展开工作单时展示运行绑定的成品版本', () => {
  const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  assert.match(source('apps/desktop/internal/heyaapi/orders.go'), /json:"artifactVersion"/);
  assert.match(source('apps/desktop/ui_task_orders.go'), /order\.Runs[\s\S]*orderRunLine\(run\)/);
  assert.match(source('apps/ios/Core/API/TaskOrder.swift'), /let artifactVersion: String\?/);
  assert.match(source('apps/ios/App/Views/TaskOrdersView.swift'), /ForEach\(order\.runs \?\? \[\]\)[\s\S]*Text\(verbatim: line\)/);
});

// both clients bind the new short-state fields the detail now carries.
for (const [path, bindings] of [
  ['apps/desktop/ui_task_orders.go', [/order\.Status/, /order\.Seat/, /order\.Review/, /markdownView/]],
  ['apps/ios/App/Views/TaskOrdersView.swift', [/order\.statusLabel/, /order\.seat/, /order\.reviewLabel/, /MarkdownText/]],
] as const) test(`折叠工作单绑定座位/状态/评审与 Markdown ${path}`, () => {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  for (const binding of bindings) assert.match(source, binding);
});
