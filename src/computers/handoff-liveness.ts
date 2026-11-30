// Ordinary snapshot changes and explicit invalidations are immediate. Activity-only changes
// share a per-task minute window, measured from the last snapshot actually enqueued.
export const BACKGROUND_STATE_MS = 60_000;
const withoutActivity = (state: string) => JSON.stringify(JSON.parse(state), (key, value) => key === 'activeAt' ? undefined : value);
export class BackgroundStateGate {
  private sentAt = new Map<number, number>();
  ready(task: number, state: string, previous: string | null, now: number): boolean {
    if (state === previous) return false;
    if (previous !== null && withoutActivity(state) === withoutActivity(previous)
      && now - (this.sentAt.get(task) ?? -Infinity) < BACKGROUND_STATE_MS) return false;
    return true;
  }
  sent(task: number, now: number): void { this.sentAt.set(task, now); }
}
