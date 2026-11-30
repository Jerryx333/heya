import { callName, onPersonalChange } from './personal.ts';

export const APPROVAL_RESET = '后台刚重启，这次的审批卡已作废，这个操作没有执行；重新发起同一操作会重新走审批，不要换写法或换工具去达成同一目的';
export const DAEMON_UNREACHABLE = '后台暂时连不上（可能在重启），这个操作没有执行；稍后重试同一操作即可，不要换写法或换工具去达成同一目的';
export const UNJUDGED_DAEMON_UNREACHABLE = 'Heya 刚换了新版本，这个会话的守卫钩子还是旧代码，看不懂新规则。正在等后台恢复，稍后重试同一操作即可。';
export const DAEMON_BAD_RESPONSE = '后台应答异常，这个操作没有执行；稍后重试同一操作即可，不要换写法或换工具去达成同一目的';
function makeOwnerSilent() { return `${callName()}未回复`; }
export let OWNER_SILENT = makeOwnerSilent();
function makeHookTimeout() { return `守卫审批超时，这个操作没有执行；不要换写法或换工具去达成同一目的，需要的话用文字问${callName()}`; }
export let HOOK_TIMEOUT = makeHookTimeout();
function makeOwnerUnreachable() { return `${callName()}暂时联系不上，请用文字提问并结束本轮`; }
export let OWNER_UNREACHABLE = makeOwnerUnreachable();
function makeOwnerRejected() { return `${callName()}拒绝了这个操作，不要换写法或换工具去达成同一目的；有疑问用文字问${callName()}`; }
export let OWNER_REJECTED = makeOwnerRejected();
onPersonalChange(() => { OWNER_SILENT = makeOwnerSilent(); HOOK_TIMEOUT = makeHookTimeout(); OWNER_UNREACHABLE = makeOwnerUnreachable(); OWNER_REJECTED = makeOwnerRejected(); });
