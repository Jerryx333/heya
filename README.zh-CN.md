# Heya

[English](README.md) | [简体中文](README.zh-CN.md)

Heya 是跑在自己常开 Mac 上的个人 AI 助手后台，配套 Mac、iPhone 和 Android App，可以跨设备把任务交给 Claude Code、Codex 等编码助手，审批危险操作，在崩溃后恢复工作，并运行定时任务。

## 主要功能

- **把编码任务交给助手。** 在 Heya 发起任务，在独立的对话里跟进进度。助手在你的主机上运行，并在项目目录里工作。
- **审批危险操作。** 命中已配置守卫规则的工具调用会暂停，等你审批。
- **重启后接着做。** Heya 保存任务状态，可恢复中断的工作。助手会话由 herdr-core 独立托管，重启后台时会话可以继续运行。
- **安排定时任务。** 设置每天或工作日定时向助手发送指令。
- **换个设备继续跟进。** 可以用本机 Mac App，也可以在配置云服务后用 Heya 账号连接 iPhone 和 Android App。

## 系统要求

- 一台能常开的 Mac，安装 Git 和 Node.js 22.19 或更新版本（含 npm）。
- 用于托管助手会话的 herdr-core，安装方法见[部署指南](docs/deploy.md)。
- 安装并登录 Claude Code 或 Codex，二选一。确保后台的 launchd PATH 能找到对应的命令。

下方步骤适用于 macOS。仓库也包含 Windows 后台、桌面构建、首次设置流程和开机启动服务。平台差异见 [Windows 设计说明](docs/design/windows.md)。

## 快速上手

1. 把下面的 URL 换成仓库页面上的克隆地址，然后在主机 Mac 上执行：

   ```sh
   git clone '<repository-clone-url>' heya
   cd heya
   npm ci
   mkdir -p -m 700 ~/.pal
   cp -n deploy/config.app-only.example.json ~/.pal/config.json
   ```

2. 打开刚复制的配置文件。示例默认使用 Claude Code。使用 Codex 时，把 `agent.kind` 改为 `"codex"`。如果 herdr-core 装在 `~/.local/bin/herdr-core` 以外的位置，设置 `agent.hcBin`。如果服务的 PATH 找不到助手命令，设置 `launchd.path`。只用 Heya App 和已登录的助手命令时，可参考内置初始化流程，把示例的 `model` 段替换为 `{"provider":"faux","responses":["请在 Heya App 中发起任务。"]}`。如需接入模型 API，见[部署指南](docs/deploy.md)。

3. 在终端检查主机，安装并启动 LaunchAgent。首次安装时，第一次检查可能会提示服务尚未安装。

   ```sh
   bin/pal doctor
   bin/pal setup --start
   bin/pal doctor
   ```

4. 在同一台 Mac 上打开 Heya，连接本机后台并发起一个任务。Mac App 会自动发起配对。如果运行的是从源码构建的桌面版，启动时将 `PAL_MAC_REPO` 指向当前检出的仓库。手动配对时，运行 `bin/pal app pair --local`，把一次性配对串粘贴到 Mac App，再在终端确认指纹一致。直接运行不带参数的 `bin/pal app pair` 会显示手机登录提示。见[桌面连接说明](apps/mac/docs/spec/connection.md)。

## 可选组件

- **aiw** 可将任务交给已配置的执行方，**agent-use** 可接入更多助手供应商和适配器。
- **chrome-use** 可提供浏览器集成，例如为工作复盘添加可选的浏览器数据来源。
- **云端中转**在起步配置中默认关闭。后台和 Mac 客户端通过 `HEYA_CLOUD_NODES` 配置 HTTPS 节点，iOS 使用同名构建设置，Android 使用 Gradle 属性 `heyaCloudCN` 和 `heyaCloudINTL`。手机 App 通过 Heya 账号登录。独立的主机中转可通过 `app.relay.url` 配置，见[部署指南](docs/deploy.md)。节点和打包设置见[开源版可选配置](docs/oss-configuration.md)。

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| [`src/`](src/) | 后台、命令行、助手会话、消息通道和状态存储 |
| [`apps/mac/`](apps/mac/) | Mac 和 Windows 桌面客户端 |
| [`apps/ios/`](apps/ios/) | iPhone 客户端 |
| [`apps/android/`](apps/android/) | Android 客户端 |
| [`docs/`](docs/) | 规格、设计和运维指南 |
| [`skills/`](skills/) | 助手技能 |
| [`store/`](store/) | 技能目录和打包的技能 |

## 文档

- [系统规格](docs/spec.md)和[设计索引](docs/design.md)
- [部署指南](docs/deploy.md)和[故障排查](docs/troubleshooting.md)
- [App API](docs/app-api.md)
- [Mac 规格](apps/mac/docs/spec.md)、[iOS 规格](apps/ios/docs/spec.md)和 [Android 构建说明](apps/android/README.md)

## 参与贡献

先看对应规格，把修改集中在相关范围内，并在拉取请求里附上复现或验证步骤。运行 `npm run typecheck` 和相关离线测试。

## 许可证

Apache-2.0。见 [LICENSE](LICENSE) 和 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
