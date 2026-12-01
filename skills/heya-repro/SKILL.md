---
name: heya-repro
description: "老板报 Heya（Mac 或 iPhone App）的问题时先复现再改：用功能地图认出是哪个功能、代码在哪，离线复现（Mac 用无窗口视图测试和离线截图，iPhone 用演示页加 SimRun 或模拟器），回报先写「复现了 / 复现不了 / main 上已修好」，复现了才动手。用于老板发来 Heya 截图、说 Heya 哪里不对、点了没反应、显示错、卡住、「？？？」。"
---

# Heya 问题先复现

老板常常只丢一张截图、一句话。先认出功能、在 main 上复现，再决定改不改：省掉对着已修好的问题白忙，也省掉没复现就猜着改、改完老板一看还是不行。

## 1. 认功能

- 分清平台：消息里「[老板用的设备]」是 MacBook / 截图是宽窗口、左侧栏 → Mac；竖屏、有状态栏、底部输入框 → iPhone。
- 打开功能地图，按截图上的英文字（标题、按钮、分组名）搜：
  - Mac：`~/code/ai/heya/apps/desktop/docs/feature-map.md`
  - iPhone：`~/code/ai/heya/apps/ios/docs/feature-map.md`
- 按「功能 → 文件 → 测试 → 怎么点到」查代码、读屏名和离线入口。改前读对应平台规格总纲 `apps/desktop/docs/spec.md` 或 `apps/ios/docs/spec.md`，再按索引读相关分册。地图找不到或写错了，先按代码找到，回报前把地图那节补对（地图「维护」一节）。

## 2. 先看是不是已经修了

- 老板在用的版本：Mac 是 `~/Applications/Heya.app`，没记提交号，按它的修改时间推断：`git -C ~/code/ai/heya log -1 --format='%h %ci' --before="$(stat -f '%Sm' -t '%Y-%m-%d %H:%M:%S' ~/Applications/Heya.app)" origin/main`（推断，回报里写明）。iPhone 由自动重签装上，同样按装的时间推断。
- `git log --oneline <那个提交>..origin/main -- <地图里的代码文件>`：之后有人改过这块，读一下提交说明是不是就是这个问题。
- 搜老板以前报过没有：`~/code/ai/heya/bin/heya decision search <词>`、`git log --oneline -i --grep=<词>`。

## 3. 在 main 上复现

都在独立的 worktree 里做（`git -C ~/code/ai/heya worktree add --detach ../heya-wt-repro-<编号> origin/main`），不动 `~/code/ai/heya`（线上目录），**不动老板开着的 Heya，不用老板的真手机**。

Mac（`apps/desktop`，命令都在这个目录、加 `env -u GOROOT`）：
- 行为类（点了没反应、输入框没清、状态不对）：照地图里列的测试写一个复现用例。`newTestApp(t, api, true)` 起一个假 daemon 的 App，`testAPI` 放假数据，可以设 `tasksSlow` 这类慢响应；`ui.NewTester(h.a.mainView, 1280, 860)` 无窗口渲染，`mustClick(t, tt, "<按钮文字>")` 点、`hasText` / `mustLabel` 看。跑：`env -u GOROOT nice -n 10 go test -p 1 -run <用例名> .`。例子：`fixes_test.go` 的 `TestSentWordsLeaveTheBoxBeforeTheListRefreshes`。
- 样子类（排版、颜色、截断）：照 `task_plan_shot_test.go` 写一个 `HEYA_SHOT` 截图用例，`saveShot` 存 PNG，`HEYA_SHOT=<目录> env -u GOROOT go test -p 1 -run <用例名> .`，自己看图，和老板的截图对比。
- 和数据、daemon 有关的（列表少了、状态不对）：先看 `~/.heya/logs` 和 `~/code/ai/heya/bin/heya` 的查询命令（`status`、`decision search` 这类，任务说明里本来就让用的）判断服务端给的数据对不对；不跑会改状态的命令，要直接读 `~/.heya/heya.db` 时用 `sqlite3 -readonly 'file:heya.db?mode=ro'`。

iPhone（`apps/ios`）：
- 编译模拟器版（一次几分钟，先看 CPU 空闲）：`xcodegen generate`，再 `nice -n 10 xcodebuild build -scheme Heya -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath <临时目录> HEYA_BUNDLE_ID_PREFIX=com.example.heya CODE_SIGNING_ALLOWED=NO -quiet`。
- 用 SimRun 跑演示页（不开模拟器窗口、不占老板屏幕，见 simrun 技能）：`simrun run --headless --mute -p repro <临时目录>/Build/Products/Debug-iphonesimulator/Heya.app -HeyaDesignDemo <页名>`（后台跑），然后 `simrun eval Heya 'app.snapshot()'` 看屏、`await app.getByRole("button", { name: "<读屏名>" }).tap()` 点、`simrun screenshot Heya -o <路径>.png` 截图，完了 `simrun quit Heya`。页名和每页有什么见地图「怎么操作和截图」。
- 一闪而过的反馈（打勾、提示）：同一个 `eval` 里点完再读屏，读到的还是点之前的样子；点完另起命令马上截图看。按钮在读屏里的 `id` 是它的 SF Symbol 名（`doc.on.doc`、`checkmark`）。
- 演示页没有要的状态：在 `App/DesignDemo.swift` 加一页（只在复现分支里），或写 XCTest（`-only-testing:` 只跑那一个类）。
- 要用 Simulator.app 时同时只开一个，用完 `xcrun simctl shutdown <UDID>`。

复现不了时，换一个条件再试一次（深浅色、窗口宽窄、辅助功能字号、慢网络、长文字），还不行就停：写明试了哪几种。

## 4. 回报

开头一句写结论，三选一：

- **复现了**：在 main 上怎么做、看到什么（附截图路径或用例名），和用户说的对得上。
- **复现不了**：试了哪几种条件都正常；推断可能差在哪（老板那边的数据、版本、设备），要老板补什么就用「问你：」问一件。
- **main 上已修好**：哪次改动修的（写「#编号 短标题」），老板那份是旧版；要更新就给出怎么换（Mac：`apps/desktop/scripts/update-local.sh`，用户点头再跑）。

复现了才动手改：先让复现用例失败，改完变绿，用例留在测试里。只在老板这一说法下没法复现、又要直接改的，回报里写明「没复现，按代码推断改的」。

## 例子

见同目录 `examples.md`：#524（Mac，发出去后输入框还留着字）和 #270（iPhone，点复制没反应）照本流程试跑的回报。

## 不要做

- 不 `open` 老板的 Heya、不跑 `update-local.sh`（换版要用户点头）、不往老板手机装东西。
- 不在 `~/code/ai/heya` 里建分支、改文件。
- 不跑全量测试，只跑复现用例和相关测试。
