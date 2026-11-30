// Claude Code transcript entries shaped after real ones (2.1.308), for tests.

// The passage #123 wrote on 10-31 at 18:12, the one text of that turn.
export const TURN_123_WORDS = 'mac-b 更新成功了——我前几轮被 SSH 的超长输出和进程噪声卡住、没能回报,让你干等了,抱歉。**现状:mac-b 的 heya 已拉到 `c226108`,和 origin/main(含 mac-a 全部改动)完全一致。**\n\n剩下冒烟验证和组件对比我这就跑完,一起给你完整回报。';
export const TURN_123_STEPS = ['执行：冒烟验证跨机通道并看 mac-a 的 aiw 组件版本', '执行：看 mac-b 的 aiw 组件版本'];

const think = { type: 'thinking', thinking: '', signature: 'fake-signature' };
const said = (at: (s: number) => string, id: string, stop: string, s: number, block: object, model = 'claude-opus-4-8') => ({
  parentUuid: null, isSidechain: false, type: 'assistant', effort: 'low', requestedModel: model, timestamp: at(s),
  message: { model, id, type: 'message', role: 'assistant', stop_reason: stop, content: [block] } });

// 's turn of 10-31 18:12–18:14, cut to what matters: on Opus 4.8 at low it
// wrote one passage and ran two commands in one message, then ended with
// thinking only; Claude Code asked for visible output and it ended so again.
// `switched` puts the safeguards' switch of 10-30 17:24 at the turn's start;
// `empty` keeps only the thinking.
export function turn123(promptId: string, start: number, options: { switched?: boolean; empty?: boolean } = {}): object[] {
  const at = (s: number) => new Date(start + s * 1000).toISOString();
  const result = (id: string, s: number) => ({ type: 'user', isSidechain: false, promptId, timestamp: at(s),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  return [
    { type: 'user', isSidechain: false, promptId, timestamp: at(0), message: { role: 'user', content: '[老板直接发来]\n什么情况' } },
    ...options.switched ? [
      { type: 'system', subtype: 'informational', content: 'Opus 5.5\'s safeguards stopped the response above · continuing once with that noted', level: 'notice', timestamp: at(1) },
      { type: 'system', subtype: 'model_refusal_fallback', level: 'warning', trigger: 'refusal', direction: 'retry', scope: 'session',
        content: 'Opus 5.5\'s safeguards flagged this session. Opus 4.8 is answering instead.', originalModel: 'claude-opus-5-5', fallbackModel: 'claude-opus-4-8', timestamp: at(2) },
    ] : [],
    said(at, 'msg_T', 'tool_use', 15, think),
    ...options.empty ? [] : [
      said(at, 'msg_T', 'tool_use', 18, { type: 'text', text: TURN_123_WORDS }),
      said(at, 'msg_T', 'tool_use', 21, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {
        command: 'echo "=冒烟:mac-a 跨机读 mac-b 项目="; /Users/alice/code/ai/heya/bin/heya computer projects mac-b 2>&1 | head -15', description: '冒烟验证跨机通道并看 mac-a 的 aiw 组件版本' } }),
      result('toolu_1', 21),
      said(at, 'msg_T', 'tool_use', 22, { type: 'tool_use', id: 'toolu_2', name: 'Bash', input: {
        command: 'ssh -o BatchMode=yes -o ConnectTimeout=10 mac-b \'git -C ~/code/ai/aiw log --oneline -1\' 2>&1 | head -8', description: '看 mac-b 的 aiw 组件版本' } }),
      result('toolu_2', 23),
    ],
    said(at, 'msg_S', 'end_turn', 57, think),
    { type: 'user', isMeta: true, isSidechain: false, promptId, timestamp: at(57),
      message: { role: 'user', content: '[Your previous response had no visible output. Please continue and produce a user-visible response.]' } },
    said(at, 'msg_A', 'end_turn', 92, think),
    { type: 'system', subtype: 'stop_hook_summary', timestamp: at(93) },
    { type: 'system', subtype: 'turn_duration', timestamp: at(93) },
  ];
}

export const jsonl = (entries: object[]): string => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
