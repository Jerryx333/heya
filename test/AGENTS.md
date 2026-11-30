# test：测试

- 全部离线：模型用 `fauxProvider()`，Discord 用假通道，`HEYA_HOME` 指向临时目录；假密钥要断言不出现在输出里（根 `AGENTS.md`）。
- 录制回放：`test/replay.test.ts` 把 `test/cassettes/*.json` 放给真 daemon，只顶替 hc 和 agent 一侧；录像带只读，带哈希，改一个字就失败。claude / codex 升级后要重录：`PATH=/opt/homebrew/bin:$PATH node scripts/replay-record.ts <场景>`，说明在 `docs/spec/operations.md`「录制回放」和 `docs/troubleshooting.md`。
- 用 `/opt/homebrew/bin/node` 跑（`PATH=/opt/homebrew/bin:$PATH npm test`）。
