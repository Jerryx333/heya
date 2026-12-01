# Heya 安卓版设计（第一版）

范围、验收：（决定见 heya decision「Heya 安卓版第一版范围和验收」）。第一版做登录、经中转连 Mac、首页、新任务、任务详情、卡片作答、账号设置、中英文；不做推送、自动更新、English、技能商店、终端、记忆、座位/分工、要事、小组件、分享、多主题。

本设计按 design-twice 得来：`design/skeleton-a.md`（Claude）、`design/skeleton-b.md`（GPT codex）。**以 B 为底子**，本文件只写合成时对 B 的改动；B 和本文件冲突时以本文件为准。

## 打分（标准事先写好、未给设计方）

| 标准 | A | B |
|---|---|---|
| 连接层对界面隐藏 | 好（MacPipe） | 更好（screens 模块编译期就碰不到 engine） |
| 断线恢复不丢事件 | 粗（游标+reset 重拉） | 好（先接 SSE 缓冲再 GET、generation 防旧响应覆盖、游标和投影一起提交） |
| 非法状态写不出来 | 好，但把单台 Mac 的 revoked 当成账号吊销（错） | 好，区分账号吊销/单台 Mac 拒绝/Mac 引擎锁定，和 iPhone 一致 |
| 能对测试向量在 JVM 上验 | 好（纯 JVM 的 crypto/protocol/domain） | 差（加密在 Android 库模块里） |
| 扩展不动核心 | 一般 | 好（新功能一个 module，只拿路径范围内的 HTTP/流能力） |
| 接口小、追一条请求文件少 | 好（协程 + Flow） | 一般（Call/enqueue 回调 + LiveData，样板多） |

B 还补了 A 漏的：协议有 `0x13` 取消帧；`POST /api/tasks` 没有 clientId，结果未知时不能自动重建；卡片作答不跨进程自动重放；stop/close/reopen 不确定时先读状态。

## 对 B 的改动

1. **加纯 JVM 模块 `:protocol`（取自 A）**：X25519 接口、握手、AES-GCM 会话、隧道帧编解码（含 0x13）、SSE 增量解析、三种签名串、JSON 编解码。`:engine` 依赖它。`./gradlew:protocol:test` 不开模拟器就跑 heya-relay `docs/testvectors.json` 和 RFC 7748 向量。B 写的「JSON 用 Android JsonReader」只在 `:engine` 里可用，`:protocol` 用自带的小 JSON 读写（不加依赖）。模块变成：`:protocol`（JVM）← `:contracts`（JVM）← `:engine`（Android）；`:ui-kit`、`:screens`、`:app` 照 B。
2. **异步用 Kotlin 协程（取自 A）**：B 的 `Call<T>.enqueue`、`ReadModel.observe`、`LiveData` 换成 `suspend fun` 和 `StateFlow`；`Cancellation` 用协程取消。kotlinx-coroutines 本来就是 Compose/AndroidX Lifecycle 的依赖，不算新加。`Outcome`/`Failure`/`Delivery` 保留：`suspend fun` 返回 `Outcome<T>`，不抛业务错误。
3. **X25519 下限（B 判为阻塞）**：minSdk 保持 29。`X25519Provider` 两个实现：API 33+ 用系统 `KeyAgreement("XDH")`；API 29–32 用移植的 TweetNaCl `crypto_scalarmult`（公有领域，约 150 行，放 `:protocol`，注释写来源）。理由：手机只用一次性临时私钥做 DH（`X25519(e,S)`、`X25519(e,f)`），静态私钥在 Mac，侧信道面极小；正确性由 RFC 7748 的两组向量、1000 次迭代向量和中转 testvectors.json 把关；两种实现在 API 33+ 的设备测试里交叉比对同一组输入。以后不再支持 Android 12 及以下时整块删除。
4. **包名** `ai.heya.android`（和 Mac 的 `ai.heya.mac` 一致），debug 加 `.debug`。
5. **构建基线**：JDK 21（本机 Homebrew openjdk@21）、Gradle wrapper、AGP 与 Kotlin 版本以首次实际构建能过为准并锁定，版本写进 `gradle/libs.versions.toml`。release APK 目标 ≤ 12 MiB（B 的预算），实测写进证据页。
6. **发布签名**：钥匙放 `~/.config/heya/android-release.jks`（不进仓库，0600），密码放登录钥匙串，构建脚本从钥匙串读。丢了钥匙朋友只能卸载重装，所以同时备份到老板的冷备（和 Mac 更新私钥同处）。

其余（存储加密、WSS 自写、两节点赛跑、重连表、SSE 同步器、首页投影、卡片类型、生命周期）全按 B。

普通首页任务行优先用服务端可选的已知 `icon`。图标缺省或未知时按 `column` 取图标，`you` 举手、`running` 转圈、`waiting` 时钟、`done` 打勾、`closed` 关闭标记。两字段均缺省时按旧状态取图标。提供了字段但两者都无法映射时显示未知图标。普通分栏任务行中，只有 `you` 显示要求作答或操作的徽标，只有 `done` 使用完成勾。「需要你」中的待处理卡片固定用举手并保留徽标。`waiting` 保留等待说明，包括 Heya 正在追问任务去向的行文。契约测试见 `HomeProjectionTest` 的 `waitingUsesClockAndNoOwnerBadge`、`unknownIconFallsBackToColumn` 和 `needsCardKeepsHandAndBadge`。
