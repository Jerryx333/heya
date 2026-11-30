// Heya's feature modules stay apart from its core (docs/design/app.md「功能模块」, #332): scripts/feature-boundary.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { boundaryErrors } from '../scripts/feature-boundary.ts';

test('the real app keeps the boundary', () => {
  assert.deepEqual(boundaryErrors(), []);
});

test('a feature using the core, or the shell using a feature, is an error', t => {
  const base = mkdtempSync(join(tmpdir(), 'heya-boundary-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const put = (path: string, text: string) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); };
  put('Core/Features/FeatureContext.swift', 'struct FeatureContext {}\n');
  put('Core/Chat/ChatModel.swift', '@MainActor @Observable\nfinal class ChatModel {\n    enum Phase {}\n}\nstruct APIClient {}\n');
  put('App/Views/Theme.swift', 'enum Palette {}\n');
  put('App/Views/Typography.swift', 'extension Font {}\n');
  put('App/Features/FeatureRegistry.swift', 'enum FeatureRegistry { static let all = [NotesFeature.feature] }\n');
  put('App/Views/HomeView.swift', 'struct HomeView { let x = FeatureRegistry.all }\n');
  put('Features/Notes/NotesView.swift', [
    'struct NotesFeature { let c: FeatureContext; let p = Palette.self; enum Phase {} }',
    '// ChatModel in a comment is fine, and "APIClient" in a string',
    'let s = "APIClient \\(1 + 2) \\"ChatModel\\""',
  ].join('\n'));
  assert.deepEqual(boundaryErrors(base), []);
  put('Features/Notes/Peek.swift', 'struct Peek { let chat: ChatModel }\n');
  put('Features/Notes/Sneak.swift', 'let line = "state: \\(APIClient.self) and \\(f("\\(String(1))"))"\n');
  put('Features/Notes/Raw.swift', 'let raw = #"a "quoted" \\(ChatModel) \\#(APIClient.self)"#\n');
  put('Features/Notes/Comment.swift', 'let a = "/*"; let c: ChatModel; let b = "*/" /* outer /* APIClient */ still comment */\n');
  put('App/Views/SettingsView.swift', 'struct SettingsView { let n = NotesFeature.self }\n');
  assert.deepEqual(boundaryErrors(base), [
    'App/Views/SettingsView.swift uses NotesFeature from Features/; only App/Features/FeatureRegistry.swift may',
    'Features/Notes/Comment.swift uses ChatModel, which is Heya\'s core; a feature has only FeatureContext, the theme and the fonts',
    'Features/Notes/Peek.swift uses ChatModel, which is Heya\'s core; a feature has only FeatureContext, the theme and the fonts',
    'Features/Notes/Raw.swift uses APIClient, which is Heya\'s core; a feature has only FeatureContext, the theme and the fonts',
    'Features/Notes/Sneak.swift uses APIClient, which is Heya\'s core; a feature has only FeatureContext, the theme and the fonts',
  ]);
});
