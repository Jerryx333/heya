# heya：给执行方的须知

先读 `docs/design.md`：它是已定决策的章节索引，按领域分在 `docs/design/` 下，读要改的那个领域的文件；与之冲突的改动先停下汇报，不要自行改设计。改动所在目录有 `AGENTS.md` 的（`src/agent/`、`src/channels/`、`src/seats/`、`src/store/`、`test/`、`apps/ios/`、`apps/desktop/`），也先读它。出了问题先查 `docs/troubleshooting.md`。

先读总纲 `docs/spec.md`（≤1 万字），再按索引读要改领域的分册。改 Heya 同样从 `apps/desktop/docs/spec.md` 或 `apps/ios/docs/spec.md` 的索引进入。改了架构、模块划分或约定，同一提交同步更新对应分册。

## 技术约束

- Node ≥ 22.19，TypeScript 只用可擦除语法（不用 enum、namespace、参数属性），Node 直接运行 `.ts`；相对导入写 `.ts` 后缀。
- 跑测试和部署以线上后台实际用的 node 为准（`ps -o command= -p $(pgrep -f 'src/cli.ts daemon')` 看 daemon 进程的 node 路径；example-mac-b 上是 /opt/homebrew/bin/node v24.22.2（example-mac-a 待核实）， 定按它测，不另装 Node 26）；终端默认的 fnm Node 不是部署用的版本，以前在 fnm Node 23 下 launchd、heya-outer 测试会失败，命令前加 `PATH=/opt/homebrew/bin:$PATH`。
- 类型检查：`npm run typecheck`（`tsc --noEmit`，再跑行数上限检查 `scripts/line-limit.ts`：业务代码每个文件 ≤ 800 行，存量超标的在 `scripts/line-baseline.json`，只许变短，变短后 `npm run lines -- --update` 锁住；新文件不进基线，基线只许调低，`--update` 遇到要调高或新增直接报错。`npm install` 会装提交前钩子（`npm run hooks` 手动装），只查本次提交改到的文件，超标或调高基线时提交被挡下——拆文件，不要绕过钩子）。测试：`npm test`（统一入口 `scripts/test.mjs`），测试文件放 `test/**/*.test.ts`。默认并发为 CPU 核数整除 4（至少 1），`npm test -- -j N` 可调，上限为核数整除 2（至少 1）；入口尝试降到 nice 10。`npm test -- --durations` 输出最慢 10 个用例；`HEYA_TEST_HEAVY=1 npm test` 显式开启耗时压力/真实期限用例。没自带超时的用例 10 分钟算失败，整次测试 11 分钟没有任何输出会被入口杀掉并报失败（`HEYA_TEST_TIMEOUT_MS` 可改）。
- 依赖锁精确版本（package.json 里不写 `^`、`~`），提交 `package-lock.json`。新增依赖须在汇报里说明理由。
- 只有 `src/core/` 可以直接 import `@earendil-works/*`；只有 `src/channels/discord/` 可以 import `discord.js`。
- 测试全部离线：模型用 pi-ai 的 `fauxProvider()`，Discord 用假的 Channel/客户端实现；不连网络、不读真实 `~/.heya`，状态目录用 `HEYA_HOME` 指向临时目录。
- 密钥不写进代码、测试、日志、错误信息；测试里的假密钥要断言不会出现在输出中。

## 范围

每单只做派单写明的任务，验收命令以派单为准，不得放宽测试。发现设计问题或范围外问题，写进汇报，不要顺手修。

## 约定（迁自本机记忆，2026-10-23）

- 写方案时先对照源码和测试核实机制、接口、配置及运行前提，未确认的信息标「待核实」。
- 本机时区是 +0700，`git cherry-pick` 会用本机时间当提交者时间；本仓库提交统一 `TZ=UTC git cherry-pick`。
- Heya 功能地图：改 Heya 先看 `apps/desktop/docs/feature-map.md`、`apps/ios/docs/feature-map.md` 按「功能 → 文件 → 测试 → 怎么点到」找入口；改了界面（页面、按钮文字、快捷键、函数名、新文件）同一提交里改地图，`npm run typecheck` 的 `scripts/feature-map.ts` 会查路径和名字还在、每个界面文件都写进了地图；提交改了界面文件却没改地图时，`commit-msg` 钩子挡下，地图确实不用改就在提交说明里写「地图不用改：<为什么>」。复现 Heya 问题时先按 `skills/heya-repro/SKILL.md` 复现，回报先写「复现了 / 复现不了 / main 上已修好」，复现了再改。
- 部署与线上运维的经验见 [docs/agent-notes.md](docs/agent-notes.md)，踩过的坑按症状查 [docs/troubleshooting.md](docs/troubleshooting.md)（每条：症状、快查、根因、修法、验证；新坑照这个格式加）。
