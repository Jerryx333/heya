import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractPresets } from '../scripts/provider-presets.ts';
import { fetchPresets, getPreset, presetApis, readPresets } from '../src/providers/presets.ts';


test('预设：沿用现有分组和 id，默认地址才决定 Agent 能力，每条记录出处', async () => {
  const groups = await fetchPresets();
  const old = JSON.parse(readFileSync(new URL('./fixtures/provider-preset-contract.json', import.meta.url), 'utf8')) as Array<{ id: string; label: string; items: Array<{ id: string; name: string }> }>;
  for (const group of old.filter(group => ['vendors', 'relays'].includes(group.id))) {
    const current = groups.find(item => item.id === group.id)!;
    assert.equal(current.label, group.label);
    for (const item of group.items) assert.ok(current.items.some(row => row.id === item.id && row.name === item.name), item.id);
  }
  const rows = readPresets();
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.ok(rows.length > 50);
  for (const row of rows) {
    assert.equal(row.source, 'magpie presets.go');
    assert.equal(row.checked, '2026-11-23');
    assert.ok(['vendors', 'relays'].includes(row.group));
    assert.notEqual(row.id, 'remote-magpie');
    const card = groups.flatMap(group => group.items).find(card => card.id === row.id)!;
    assert.equal(card.agents.includes('claude'), Boolean(row.anthropic));
    assert.equal(card.agents.includes('codex'), Boolean(row.responses));
    for (const value of [row.chat, row.responses, row.anthropic, row.keysUrl]) if (value) {
      assert.equal(new URL(value).protocol, 'https:');
      assert.doesNotMatch(value, /[?&](?:aff|ref|utm_\w+)=/i);
    }
  }
  assert.equal(presetApis('zhipu')?.responses, 0);
  assert.equal(getPreset('bedrock')?.anthropic, 'https://bedrock-runtime.us-east-1.amazonaws.com/anthropic');
  assert.equal(getPreset('qwencloud')?.chat, 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1');
  assert.equal(getPreset('missing'), undefined);
  rows[0].name = 'changed';
  assert.notEqual(readPresets()[0].name, 'changed');
});

test('预设生成器：解析常量、函数和嵌套默认区域，不吞掉未知表达式', () => {
  const source = `
const ConstantID = "sample"
func base(region string) string { return "https://" + region + ".test/v1" }
var presets = []PresetDef{
  // 注释中的括号：{ }
  {ID: ConstantID, Name: "A {sample}", Kind: KindVendor, Chat: base("default"),
   KeysURL: "https://console.test/keys?aff=magpie&tab=api&utm_source=ad#panel",
   Regions: []Region{{ID: "default", Chat: base("default")}, {ID: "other", Responses: "https://other.test"}}},
  {ID: "local", Name: "Local", Kind: KindLocal, Chat: "http://localhost"},
  {ID: "remote-magpie", Name: "Remote", Kind: KindRemote},
}`;
  const rows = extractPresets(source);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chat, 'https://default.test/v1');
  assert.equal(rows[0].responses, undefined);
  assert.equal(rows[0].keysUrl, 'https://console.test/keys?tab=api#panel');
  assert.throws(() => extractPresets(source.replace('base("default")', 'unknown("default")')), /未核实/);
});
