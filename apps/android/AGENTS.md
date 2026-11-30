# Heya Android：给执行方的须知

先读根目录 `AGENTS.md`、根规格总纲 `docs/spec.md` 和本目录 `docs/design.md`，再按总纲索引读相关服务端分册。合成设计优先于 `docs/design/skeleton-b.md`；与已定设计或线上协议冲突时先报告，不自行改协议。

- JDK 21；版本锁在 `gradle/libs.versions.toml`，Gradle 使用提交的 wrapper。minSdk 29、compileSdk/targetSdk 35、Build Tools 35.0.0。
- `protocol` / `contracts` 是纯 JVM；`engine` 依赖二者；`screens` 只能依赖 `contracts` / `ui-kit`，不能引用 engine、连接或密钥；`app` 手工装配。
- 不加 AndroidX / Kotlin 官方之外的依赖。测试框架的必要传递依赖仅用于测试，不进入 APK。小 JSON codec 自带，禁止引入网络、DI 或密码第三方库。
- 协议测试完全离线，不连账号或真实服务。向量固定来源提交和 SHA-256；改密码代码必须同时跑两套实现的 RFC 7748 和中转向量。
- 系统 XDH 只在 API 33+ 选用；API 29–32 用 TweetNaCl 移植。临时私钥、正文、nonce、签名、配对码不进日志；错误只报类别。
- 私人值、域名、设备标识、签名钥匙和密码不进仓库；构建配置放忽略文件或运行时注入。发布钥匙在仓库外安全保存，调试钥匙只在 `.gradle-home`。
- `GRADLE_USER_HOME` 指向本目录 `.gradle-home`；不写 `~/.gradle`。SDK 用现有安装，不自行安装 SDK 组件。
- 界面文字放 Android 字符串资源，英文 `values` 和中文 `values-zh` 同时维护；不在界面代码拼接文案。协议常量不翻译。
- 默认只运行本单测试，worker ≤2、测试进程为 1；验收 `./gradlew :protocol:test :contracts:test :app:assembleDebug`。APK 生成不等于真机兼容性验收。
- 每单只做明确范围；实现变化更新本目录说明，范围外问题只记录。
