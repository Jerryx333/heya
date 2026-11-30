import { callName } from '../agent/personal.ts';
// `heya settings`: what Heya's settings pages show, on one screen. Read only; the
// AI reads it (--json) before it changes anything, and to say what it changed.
import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { policy } from '../team/policy.ts';
import { GUARDS } from '../team/pick.ts';
import { LANES, type Roster } from '../team/types.ts';
import { readDispatch } from '../seats/dispatch.ts';
import { readPrivacy } from '../setup/privacy.ts';
import { readMacLocal } from './mac-local.ts';
import { smallModelText } from './small-model.ts';
type Context = { config: Config; store: Store; roster: Roster; now: number };
export function settingsSnapshot(home: string, { config, store, roster, now }: Context) {
  const current = policy(store), dispatch = readDispatch(config.app?.aiwState, now);
  // Heya for friends has no seat table: the chat runs as an account's tool.
  const chat = store.currentAgentSession('main')?.seat ?? config.agent?.seat ?? (config.agent?.account ? `${config.agent.account}（${config.agent.kind === 'codex' ? 'Codex' : 'Claude Code'}）` : null);
  return {
    dispatch: config.app?.aiwState ? { on: !dispatch.off, until: dispatch.until } : null,
    guards: current.guards,
    fallback: Object.fromEntries(LANES.map(lane => [lane, current.fallback[lane]])) as Record<string, string[]>,
    rules: current.rules.map(rule => ({ id: rule.id, kind: rule.kind, lane: rule.lane, seats: rule.seats })),
    sources: roster.sources.map(source => ({ id: source.id, label: source.label, paused: !!source.paused, trusted: source.trusted, noPrivate: !!source.noPrivate,
      models: roster.models.filter(model => model.source === source.id).map(model => ({ seat: model.seat, label: model.label, model: config.seats?.[model.seat]?.model ?? null,
        effort: config.seats?.[model.seat]?.effort ?? null, cost: model.cost, paused: model.paused, canWrite: model.canWrite })) })),
    chat, smallModel: smallModelText(config), mac: readMacLocal(),
    privacy: readPrivacy(home).map(record => ({ who: record.responsible, missing: Object.entries(record.permissions).filter(([, state]) => state !== 'granted').map(([key]) => key) })),
  };
}

const LANE_WORDS: Record<string, string> = { write: '写代码动手', review: '检查', draft: '查资料起草' };
export function settingsText(s: ReturnType<typeof settingsSnapshot>): string {
  const lines = [
    `转活：${s.dispatch === null ? '这台没有接派单' : s.dispatch.on ? '允许 AI 把活转给别的 AI' : `关着${s.dispatch.until ? `，到 ${new Date(s.dispatch.until).toLocaleString('zh-CN', { hour12: false })}` : '，直到打开'}`}`,
    ...Object.entries(s.guards).flatMap(([id, on]) => {
      const guard = GUARDS[id as keyof typeof GUARDS];
      return guard ? [`底线「${guard.label}」：${on ? '开' : '关'}（heya team guard ${id}）`] : [];
    }),
    `默认分工：${LANES.map(lane => `${LANE_WORDS[lane]} ${s.fallback[lane]!.length ? s.fallback[lane]!.join(' → ') : '主 Agent 自己做'}`).join('；')}`,
    `我的规则：${s.rules.length ? `${s.rules.length} 条（heya team rules）` : '没有'}`,
    `聊天用：${s.chat ?? '没设'}`,
    ...s.sources.map(source => `来源 ${source.id}「${source.label}」：${source.paused ? '已暂停' : '在用'}，私人内容标记 ${source.noPrivate ? '不给' : '允许'}（已取消，不再拦），旧信任标记 ${source.trusted ? '是' : '否'}；`
      + source.models.map(model => `${model.seat}${model.model ? ` ${model.model}` : ''}${model.effort ? ` ${model.effort}` : ''}${model.paused ? ' 已暂停' : ''}`).join('、')),
    `小模型（起标题、判活类、写规则草稿）：${s.smallModel}`,
    `这台 Mac 的助手名字：${s.mac.assistantName}`,
    `这台 Mac 的主题：${s.mac.theme}，${{ system: '跟随系统', light: '亮色', dark: '暗色' }[s.mac.mode]}；任务页 Open in Terminal：${s.mac.openInTerminal ? '显示' : '不显示'}；崩溃报告：${{ on: '自动发', off: '不发', ask: '崩了再问' }[s.mac.crashReports]}`,
    ...s.privacy.length ? s.privacy.map(row => `权限 ${row.who}：${row.missing.length ? `缺 ${row.missing.join('、')}（heya privacy open …，要${callName()}自己在系统设置里打勾）` : '都给了'}`) : ['权限：还没有记录（heya privacy）'],
  ];
  return lines.join('\n');
}
