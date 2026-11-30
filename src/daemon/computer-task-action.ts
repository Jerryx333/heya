type Action = (id: number, action: 'stop' | 'close' | 'reopen' | 'interrupt', cascade: boolean) => Promise<unknown>;
const wired = Symbol('computer task action');
export type ComputerTaskAction = Action & { [wired]: true };

// Ordinary function assignment permits dropping arguments. Require all three
// at this boundary, where dropping cascade would close a retired copy's family.
export function computerTaskAction<F extends Action>(action: F & (Parameters<F>['length'] extends 3 ? unknown : never)): ComputerTaskAction {
  return Object.assign(action, { [wired]: true as const });
}

export function routerComputerTaskAction(router: () => Pick<import('../agent/router.ts').AgentRouter, 'taskAction'> | undefined): ComputerTaskAction {
  return computerTaskAction((id, action, cascade) => {
    const current = router();
    return current ? current.taskAction(id, action, cascade) : Promise.reject(new Error('Router unavailable'));
  });
}
