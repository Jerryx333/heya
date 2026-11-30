import { initializeTeam, changePause } from '../team/service.ts';
import { currentRoster } from '../team/context.ts';
import { pausedSeats } from '../team/admission.ts';
// `heya seat list | off <座位> | on <座位> | concurrency <座位> <并发数>`: the owner's seat
// switch and a seat's concurrency from the Mac terminal (docs/design.md「座位开关」,
// docs/spec.md「座位」). Writes pauses and derives aiw's override; the concurrency is the
// Agent catalog's (src/seats/concurrency.ts). The daemon reads the same files and database,
// so it need not be running.
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { Store } from '../store/index.ts';
import { AiwSeatsError, readAiwSeats, seatSwitchRows } from './aiw.ts';
import { SeatConcurrencyError, setSeatConcurrency } from './concurrency.ts';

const USAGE = 'seat: 用法 heya seat list [--json] | heya seat off <座位> | heya seat on <座位> | heya seat concurrency <座位> <并发数>';

export function seatCli(home: string, args: string[], _env: NodeJS.ProcessEnv = process.env, out = console.log, err = console.error): number {
  const list = args[0] === 'list' && (args.length === 1 || (args.length === 2 && args[1] === '--json'));
  const concurrency = args[0] === 'concurrency' && args.length === 3;
  if (!list && !concurrency && !(args.length === 2 && (args[0] === 'off' || args[0] === 'on'))) { err(USAGE); return 1; }
  // A task's AI may switch a seat too: a pause is undone as easily.
  const config = readConfig(home);
  // An Agent catalog's seats are the catalog's own: no legacy seat table is needed to name one.
  const catalog = config.agentCatalogVersion === 1;
  if (!catalog && !config.seats) { err('seat: 没有配置座位表'); return 1; }
  // The concurrency is the catalog's alone: a machine that dispatches nowhere can still set it.
  if (concurrency) {
    const name = args[1]!, n = Number(args[2]);
    try {
      const set = setSeatConcurrency(home, name, n);
      out(`${name}（${set.agent}/${set.account}）的并发数${set.changed ? `改成 ${set.after}` : `已经是 ${set.after}`}`
        + `${set.changed ? '；Heya 后台空闲时会重启一次，新的数对它生效' : ''}`);
      return 0;
    } catch (error) {
      // Only our own messages: never a path or a file's text.
      err(`seat: ${error instanceof SeatConcurrencyError ? error.message : '并发数没改成'}`);
      return 1;
    }
  }
  if (!config.aiwConfig) { err('seat: 没有配置 aiwConfig（aiw 本地配置的路径），开关不了座位'); return 1; }
  try {
    if (list) {
      const store = new Store(join(home, 'heya.db'));
      let rows: { name: string; label: string; disabled: boolean; switchable: boolean }[];
      try {
        initializeTeam(store, config, Date.now());
        const switched = { ...readAiwSeats(config.aiwConfig), disabled: pausedSeats(store, currentRoster(store, config.seats)) };
        // A catalog machine has no seat table of its own: the seats are those the catalog runs.
        rows = catalog
          ? currentRoster(store, config.seats).models.map(model => ({ name: model.seat, label: model.label, disabled: switched.disabled.has(model.seat), switchable: switched.listed.has(model.seat) }))
          : seatSwitchRows(config.seats!, switched);
      } finally { store.close(); }
      if (args[1] === '--json') out(JSON.stringify({ seats: rows }));
      else for (const row of rows) out(`${row.name}\t${row.label}\t${!row.switchable ? '不归 aiw 派单' : row.disabled ? '已停用' : '在用'}`);
      return 0;
    }
    const disabled = args[0] === 'off', name = args[1]!;
    const store = new Store(join(home, 'heya.db'));
    try {
      initializeTeam(store, config, Date.now());
      const changed = changePause(store, currentRoster(store, config.seats), { seat: name }, disabled, Date.now());
      out(`${name} ${disabled ? (changed ? '已停用' : '本来就是停用的') : (changed ? '已启用' : '本来就在用')}`);
      return 0;
    } finally { store.close(); }
  } catch (error) {
    // Only our own messages: never a path or a file's text.
    err(`seat: ${error instanceof AiwSeatsError ? error.message : error instanceof Error && error.message === 'not-found' ? '没有这个座位' : '操作失败'}`);
    return 1;
  }
}
