# src/store：状态库

- 设计读 `docs/design/core.md`「存储与崩溃续跑」「出站」「审批」，记忆和复盘读 `docs/design/memory.md`。
- 语句缓存的约定在 `docs/spec/core.md`「代码约定」。`index.ts` 已接近每个文件 800 行的上限（`scripts/line-limit.ts`）：新表、新查询放进新文件。已有领域的方法在对应领域文件里改（`docs/spec/core.md` 目录表 `src/store/` 一行列了哪个领域在哪个文件），`Store` 上只留一行委托。
