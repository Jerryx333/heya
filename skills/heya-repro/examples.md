# 先复现：试跑的两个例子

拿老板以前报过、已经修掉的两个问题，当作今天刚收到，照 SKILL.md 走一遍。

## #524 Mac：发出去后输入框还留着字

用户原话：「这是已经发出去了吧，但是输入框里还有这个。貌似是一个缺陷」，附 Mac 截图（任务页，消息上标着 Working on this，底部输入框里还是「全量测试一下」，左下转圈「还在做（已 21 秒）」）。

- 认功能：设备是 MacBook，截图上有「Queue」按钮和 Working on this → Mac 地图「任务页」的输入框与排队发送，代码 `ui_task_send.go`、`internal/appstate/actions.go`，测试 `fixes_test.go`。
- 已修没有：`git log` 这几个文件，有「Heya Mac：消息送达就清空任务输入框，不等任务列表刷新完」。
- 复现：在 main 上写（这里直接用那次留下的）用例 `TestSentWordsLeaveTheBoxBeforeTheListRefreshes`：假 daemon 的任务列表 3 秒才回，点「Queue」后看输入框。main 上通过（0.06 秒清空）；同一用例放到修复前那个提交上跑，失败：`the send waited 3.003s for the list`。

回报：

> main 上已修好：#524 发送后输入框残留，在旧版上复现了（任务列表慢的时候，点 Queue 要等列表刷新完才清空输入框），main 上同样条件下立刻清空。你那份 Heya 是这次修复之前装的，换新版就好；要换的话我跑一下更新。

## #270 iPhone：点复制没反应

用户原话：「点击复制没反应 需要优化一下」，附 iPhone 截图（任务页，自己发的一条消息下面有复制和编辑两个图标）。

- 认功能：竖屏、状态栏 → iPhone 地图「任务页」里自己消息下的操作，代码 `App/Views/ChatRowView.swift` 的 `OwnerActions`、`CopyButton`，演示页 `task`。
- 已修没有：`git log` 这个文件，有「Heya iOS: copy button shows a tick and taps on success」。
- 复现：编译模拟器版，`simrun run --headless --mute -p repro592 Heya.app -HeyaDesignDemo task`，点读屏里名为「Copy」的按钮（`id="doc.on.doc"`），马上截图：图标变成对勾（截图存在当时的临时目录）。旧版代码里那个按钮只写剪贴板，没有任何反馈（推断，看的是修复前的代码，没在旧版上编译）。

回报：

> main 上已修好：#270 点复制没反应，main 上点复制后图标会变成对勾一秒半、手机轻震一下（模拟器上看到了对勾，震动模拟器看不到）。你手机上那版是修复前装的（推断，按装的时间），换上新版就好。
