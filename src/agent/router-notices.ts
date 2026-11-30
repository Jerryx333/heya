import type { AgentRouterDeps } from './router.ts';
import type { AgentRequest, AgentSession } from '../store/index.ts';
import { HANDOFF_OUTLET } from './rotation.ts';
import { callName } from './personal.ts';
import { untilText } from './schedules.ts';
import { settingLine } from './provenance.ts';

export function attachRouterNotices(deps: AgentRouterDeps, logical: string, session: AgentSession, batch: AgentRequest[]): AgentRequest[] {
const { store } = deps;
  const told = logical === 'main' && batch.every(request => request.destination !== HANDOFF_OUTLET);
  const reordered = told ? store.pendingSeatRolesNotice(session) : undefined;
  const notice = reordered || (told && store.pendingSeatSwitchNotice(session)) ? store.seatRoles(deps.seatRoles) : undefined;
  if (notice) {
    const disabled = deps.disabledSeats?.() ?? new Set<string>();
    const order = (names: string[]) => names.filter(name => !disabled.has(name)).join(' → ') || '不用';
    const off = Object.keys(deps.seats ?? {}).filter(name => disabled.has(name));
    const setting = settingLine(`分工变了（${reordered ? '派单顺序' : '座位开关'}）：写代码 ${order(notice.write)}；评审 ${order(notice.review)}；起草 ${order(notice.draft)}。${off.length ? `已停用、不要派：${off.join('、')}。` : ''}以后按这个顺序点名座位。`);
    if (store.attachSeatRolesNotice(batch[0].requestId, session, setting)) {
      batch = batch.map(request => store.agentRequest(request.requestId)!);
    }
  }
  const dispatch = told ? deps.dispatchState?.() : undefined;
  const state = dispatch?.off ? `off:${dispatch.until ?? 'forever'}` : 'on';
  if (dispatch && store.dispatchNoticeState(session.id) !== state) {
    const setting = settingLine(dispatch.off
      ? `${callName()}关了派单（${untilText(dispatch.until, deps.timezone, deps.now())}）：自己做，不要主动派单；${callName()}点名派给某个座位时照做。新开的任务默认不派单，要让哪个任务派单，开任务时用 --allow 写上座位，正在跑的用 heya task allow。`
      : `${callName()}打开了派单：照派单顺序点名座位，新开的任务也照派单顺序放行。`);
    if (store.attachDispatchNotice(batch[0].requestId, session.id, state, setting)) {
      batch = batch.map(request => store.agentRequest(request.requestId)!);
    }
  }
  return batch;
}
