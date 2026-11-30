# src/agent：分身模式

- 设计先读 `docs/design/agent.md`（会话、hook、守卫、换会话、Claude 掉登录）；任务和派单读 `docs/design/tasks.md`；座位读 `docs/design/seats.md`。
- 调 claude / codex 进程的边界是 `hc.ts`（heya 发出去的；`herdr.ts` 只剩运行时接口的类型）和 `hook-cli.ts`、`ingest.ts`、`transcript.ts`（agent 发回来的）。改这几处要跑 `npm test -- test/replay.test.ts`：录制回放用例核对 heya 发出去的和落库结果，见 `docs/spec/operations.md`「录制回放」。
- 改人设（`persona.ts`）要更新 `test/agent-seat-dispatch.test.ts` 里的哈希。
- 出了问题先查 `docs/troubleshooting.md`「分身会话」。
