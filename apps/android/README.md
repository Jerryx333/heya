# Heya Android（页面阶段）

已实现纯 JVM 协议、业务合同、引擎和第一版 Compose 页面。页面覆盖登录、首页、新任务、任务详情、卡片和设置；debug 支持离线演示。附件下载经签名隧道读取，使用 50 MiB 磁盘 LRU 与页面采样解码。

在本目录设置 `JAVA_HOME=/opt/homebrew/opt/openjdk@21`、`ANDROID_HOME="$HOME/Library/Android/sdk"` 后运行：

```sh
./gradlew:protocol:test:contracts:test:engine:testDebugUnitTest:app:assembleDebug
```

wrapper 默认使用本目录 `.gradle-home` 缓存、Android 偏好和临时目录，Kotlin 进程内编译；最多两个 worker、一个测试进程。调试钥匙不存在时由构建任务使用 JDK `keytool` 自动创建。需要已有 SDK Platform 35 / Build Tools 35.0.0，不自动安装 SDK。

- APK：`app/build/outputs/apk/debug/app-debug.apk`，包名 `ai.heya.android.debug`。
- 测试报告：各模块的 `build/reports/tests/`；引擎为 `testDebugUnitTest/index.html`。
- 页面只注入 `contracts` 的 `Accounts`、`Connection`、`Tasks`、`Cards`、`Images` 和 `BrowserLauncher`。状态通过 `StateFlow` 读取，业务调用为 `suspend` + `Outcome`。协程取消向上传递。
- `HeyaEngine.create(context)` 手工组装账号、设备钥匙、加密存储、WSS、双节点拨号、隧道、同步器及任务服务；实现类保持 internal。实现索引见 [第二阶段规格](docs/spec.md)。
- 锁定 Gradle 8.10.2、AGP 8.7.3、Kotlin 2.0.21。新增 `kotlinx-coroutines-core:1.6.4` 用于协程/StateFlow，`androidx.browser:browser:1.0.0` 用于基础 Custom Tabs。APK 运行时门禁仅精确放行 AndroidX 传递引入的 `com.google.guava:listenablefuture:1.0`。依赖锁和 SHA-256 校验元数据已更新，门禁随 `assembleDebug` 执行。
- 所有测试离线，使用 JUnit/kotlin-test、假 HTTP/Socket、内存存储及 JDK 密码实现。没有 Robolectric、MockK 或真实服务器调用；Compose UI 测试放在 `screens/src/androidTest`。

合成设计见 [design.md](docs/design.md)。协议向量来源见 [protocol SOURCES](protocol/src/test/resources/SOURCES.md)，首页夹具来源见 [home SOURCES](engine/src/test/resources/home/SOURCES.md)。


页面静态检查：`python3 scripts/check-ui.py`。设备测试：`./gradlew:screens:connectedDebugAndroidTest`，使用官方 Android Test Orchestrator 逐例隔离，单例崩溃不拖垮余下测试。

启动 HeyaTest 并完成 debug 整包构建后，`sh scripts/demo-pages.sh` 安装并逐页冷启动、保存 19 张演示截图，默认输出 `.gradle-home/ui-evidence/`（可用 `HEYA_OUTPUT` 指定），包含失败消息 `failed-message`、等待 Mac 确认 `pending` 和已关闭任务 `closed-task`。指定页用 `adb shell am start -n ai.heya.android.debug/ai.heya.android.MainActivity --es demo closed-task`；其他名称见第三阶段验收页。默认跟随系统语言 / 明暗，设置可切简体中文和 English 界面；不包含英语学习功能。

云账号默认使用官方中转。可通过 Gradle 属性 `heyaCloudCN` 和 `heyaCloudINTL` 覆盖相应节点，任一属性设为 `off` 可关闭。见[开源版可选配置](../../docs/oss-configuration.md)。

## 发布 APK

版本 `0.1.0`（versionCode `1`），正式包名 `ai.heya.android`。任务状态只有 `running` / `idle` 可输入；关闭或停止后输入区显示「这单已关闭，重新打开后再说」和「重新打开」。点击直接重开，收到最新 idle 状态后恢复输入；正在关闭/停止或未知状态暂不能重开。

首次只在安全的本机交互式生成正式钥匙（本工作单不会执行）：

```sh
umask 077
mkdir -p "$HOME/.config/heya"
keytool -genkeypair -storetype PKCS12 -keystore "$HOME/.config/heya/android-release.jks" -alias heya -keyalg RSA -keysize 3072 -validity 10000
chmod 600 "$HOME/.config/heya/android-release.jks"
```

`keytool` 交互输入口令（不要覆盖已有钥匙）；口令用交互方式存入钥匙串，避免把密码放进参数：打开「钥匙串访问」，在登录钥匙串新建密码项目，项目名称填 `heya-android-release`，保存同一口令。钥匙文件和密码另行安全备份；**丢失原钥匙后无法覆盖更新，朋友只能卸载重装，应用本地数据会丢失**。

运行 `sh scripts/release-apk.sh`：先 `assembleRelease`，再由 Build Tools 35.0.0 的 `apksigner verify --print-certs` 验签（只显示证书 SHA-256 指纹），成功后导出 `dist/Heya-0.1.0.apk`，打印大小与文件 SHA-256。`dist/` 已忽略，不提交 APK。

钥匙库路径可通过 `HEYA_ANDROID_KEYSTORE` 覆盖，口令优先读运行时环境变量 `HEYA_ANDROID_KEYSTORE_PASS`，未提供时读 macOS 登录钥匙串，再读钥匙库旁 0600 的 `android-release.pass`（ssh 会话里钥匙串常锁着；公司那台 Mac 用这种，同 Mac 更新私钥的存法）。同一把钥匙在 example-mac-b 和公司 Mac 各存一份，两台打出的包签名相同，覆盖升级不受影响。不要把口令写进 Gradle 配置、脚本、命令历史或日志；发布禁止 configuration cache，脚本也显式关闭它。缺少钥匙库或无法读取口令会明确报错；debug 构建不读取发布口令。


## 发布给朋友

朋友在手机浏览器打开下载地址装：海外 `https://relay.example.com/dl/heya/Heya.apk`，国内 `https://cloud.example.com/dl/heya/Heya.apk`（`Heya.apk` 总是最新，`Heya-<版本>.apk` 留档）。example-mac-b 和公司 Mac 都能发（同一把钥匙，签名相同，可互相覆盖升级，已实测）。

1. 改 `app/build.gradle.kts` 的 `versionName` 和 `versionCode`（只增不减，否则装不上）。
2. `sh scripts/release-apk.sh`，核对打印的证书 SHA-256 是 `2e9619a4…375407`。
3. 传海外：`scp dist/Heya-<版本>.apk oracle:<dl>/heya/.Heya-<版本>.apk.tmp`（`<dl>` 见 heya-relay `docs/deploy.md`「下载目录」），在 oracle 上 `sha256sum -c` 后改名成 `Heya-<版本>.apk`，再复制一份改名成 `Heya.apk`。
4. 同步国内：经 `heya-cn`（公司 Mac 上的 ssh 别名）在 `/var/www/heya/dl/heya` 里从海外地址 curl 下来、`sha256sum -c` 通过再改名；两台之间每秒几十 KB，3 MB 要一两分钟，超时就重试。
5. 从两个公网地址各下载一次核对 SHA-256。

任务已关闭组：contracts 按 closedAt 倒序、同值编号倒序；缺失时退回 max(createdAt, reportedAt)。engine 从任务 JSON 解码该可空毫秒字段；其他组排序不变。Android 当前没有创建时间排序选项。
