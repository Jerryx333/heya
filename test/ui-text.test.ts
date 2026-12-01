import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, isUICode, literals, lowered, raised } from '../scripts/ui-text.ts';

test('ui text: which files are checked', () => {
  assert.ok(isUICode('apps/desktop/ui_tasks.go'));
  assert.ok(isUICode('apps/desktop/internal/appstate/actions.go'));
  assert.ok(isUICode('apps/ios/Core/Chat/StatusFormat.swift'));
  assert.ok(isUICode('apps/ios/Widget/HomeWidgetView.swift'));
  assert.ok(!isUICode('apps/desktop/ui_tasks_test.go'));
  assert.ok(!isUICode('apps/desktop/locales/catalog_gen.go'));
  assert.ok(!isUICode('apps/desktop/internal/features/english/texts.go'));
  assert.ok(!isUICode('apps/ios/Core/L10n/Texts/SettingsText.swift'));
  assert.ok(!isUICode('apps/ios/Features/English/L10n/EnglishText.swift'));
  assert.ok(!isUICode('apps/ios/App/DesignDemo.swift'));
  assert.ok(!isUICode('apps/ios/Tests/ChatModelTests.swift'));
  assert.ok(!isUICode('src/agent/router.ts'));
});

test('ui text: Chinese anywhere, words only where they are shown', () => {
  const go = [
    'ui.Text(c, locales.SettingsTitle())',          // 1: the catalog
    'ui.Text(c, "设置")',                            // 2: Chinese
    'ui.ButtonBase(c).Label("Open").Tooltip(tip)',   // 3: words, shown
    'a.log.Error("app run", "err", err)',            // 4: a log line
    '// ui.Text(c, "注释里的不算")',                  // 5: a comment
    'return errors.New("读不出来")',                  // 6: Chinese in a package that draws nothing
    'ui.Text(c, "Heya")',                            // 7: a name
    'name := "任务标题" // l10n:content 演示数据',     // 8: marked as content
    '{Label: "New Task", Click: open},',             // 9: a menu item
    'key := `raw 文字`',                              // 10: Chinese in a raw string
    'ui.Text(c, "·")',                               // 11: no words
  ].join('\n');
  assert.deepEqual(literals('apps/desktop/x.go', go), [2, 3, 6, 9, 10]);
  const swift = [
    'Text(L.settings.language)',                     // 1
    'Text("Settings")',                              // 2
    'Text(verbatim: task.title)',                    // 3
    'guard let policy else { return "读取中…" }',     // 4
    'f.locale = Locale(identifier: "en_US_POSIX")',  // 5
    '.navigationTitle("设备")',                       // 6
    'Button("Save", action: save)',                  // 7
    '/* Text("块注释") */',                           // 8
  ].join('\n');
  assert.deepEqual(literals('apps/ios/App/X.swift', swift), [2, 4, 6, 7]);
});

test('ui text: the baseline only shrinks', () => {
  assert.deepEqual(check({ 'a.go': [3, 9] }, { 'a.go': 2 }), []);
  assert.match(check({ 'a.go': [3, 9, 12] }, { 'a.go': 2 })[0]!, /比基线 2 处多/);
  assert.match(check({ 'new.go': [7] }, {})[0]!, /第 7 行直接写了界面文字/);
  assert.deepEqual(lowered({ 'a.go': [3], 'b.go': [] }, { 'a.go': 2, 'b.go': 4, 'gone.go': 1 }), { 'a.go': 1 });
  assert.equal(raised({ 'a.go': 3, 'b.go': 1 }, { 'a.go': 2, 'b.go': 1 }).length, 1);
  assert.equal(raised({ 'new.go': 1 }, {}).length, 1);
});
