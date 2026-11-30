import { callName, onPersonalChange } from './personal.ts';

function makeApprovalExpired() { return `${callName()}没有在期限内批准，这个操作没有执行；不要换写法或换工具去达成同一目的，需要的话用文字问${callName()}`; }
export let APPROVAL_EXPIRED = makeApprovalExpired();
function makeInterrupted() { return `${callName()}发来了新消息，这一轮被打断了：这个操作没有执行。不要再调用工具，直接结束本轮；新消息会在下一轮送到。`; }
export let INTERRUPTED = makeInterrupted();
function makeQuestionInvalid() { return `这个提问没法转给${callName()}，请用文字提问并结束本轮`; }
export let QUESTION_INVALID = makeQuestionInvalid();
function makeInvalid() { return `守卫审批请求无效，这个操作没有执行；不要换写法或换工具去达成同一目的，有疑问用文字问${callName()}`; }
export let INVALID = makeInvalid();
function makeScanFailed() { return `heya 检查派单说明时出错，这一单没有派出；不要换写法或换座位去发同样的内容，稍后再试或用文字问${callName()}。`; }
export let SCAN_FAILED = makeScanFailed();
function makeDispatchChanged() { return `说明文件或附件在${callName()}批准之后改过，这一单没有派出；重新派单时 heya 会再检查一次。`; }
export let DISPATCH_CHANGED = makeDispatchChanged();
onPersonalChange(() => { APPROVAL_EXPIRED = makeApprovalExpired(); INTERRUPTED = makeInterrupted(); QUESTION_INVALID = makeQuestionInvalid(); INVALID = makeInvalid(); SCAN_FAILED = makeScanFailed(); DISPATCH_CHANGED = makeDispatchChanged(); });
