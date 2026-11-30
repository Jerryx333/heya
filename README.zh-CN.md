# Heya

[English](README.md) | [简体中文](README.zh-CN.md)

Heya 是在你自己的电脑上运行的 AI agent 编排工具，用来统一调度 Claude Code、Codex 等编码 agent，把任务派给合适的 agent，请另一家模型供应商的 agent 交叉评审，审批危险操作，在崩溃后续跑，并安排定时任务。你可以用 Mac、Windows、iPhone 和 Android App 随时跟进。

## 可以编排什么

- **接入多个 agent 并分工。** 用 Claude Code 或 Codex 主导编码任务。按工具、账号和模型配置座位，再分配修改、评审和调研角色。macOS 还可接入 WorkBuddy、Qoder、OpenCode 和 Qwen Code。见 [Agent 名录](docs/design/agent-catalog.md)和[座位配置](docs/design/seats.md)。
- **派单与交叉评审。** 配置 aiw 后，把工作交给符合要求的座位，并安排另一家模型供应商的座位做只读评审。Windows 支持向 WorkBuddy 国内版前台派单。见[评审座位选择](src/agents/check-suggestion.ts)和 [Windows 派单](docs/design/windows.md#windows-派单2026-11-27-改定-第-4-步)。
- **审批危险操作。** 命中已配置守卫规则的工具调用会暂停，等你审批。见[审批](docs/design/core.md#审批)。
- **崩溃后接着做。** Heya 保存任务状态，以便恢复中断的工作。herdr-core 独立托管 agent 会话，后台重启时会话可以继续运行。见[存储与崩溃续跑](docs/design/core.md#存储与崩溃续跑)。
- **安排定时任务。** 可以安排一次性任务，也可以按周期发送指令，例如每个工作日运行一次。见[定时任务](docs/design/tasks.md)。
- **跨电脑和设备跟进。** 将任务发给另一台已连接的电脑，在执行端或发起端跟进进度。桌面 App 支持 Mac 和 Windows。配置 Heya 云端中转后，可以在 iPhone 或 Android App 登录并跟进任务。见[跨电脑任务](docs/spec/computers.md)、[桌面连接](apps/mac/docs/spec/connection.md)和[云端配置](docs/oss-configuration.md)。

## 系统要求

| macOS | Windows |
| --- | --- |
| 按下方步骤从源码启动时，需要一台能常开的 Mac，安装 Git 和 Node.js 22.19 或更新版本（含 npm）。安装 herdr-core，并登录 Claude Code 或 Codex。后台的 LaunchAgent PATH 须能找到对应命令。见[部署指南](docs/deploy.md)。 | 需要 Windows x64 电脑和用于保存 Heya 状态的本机 NTFS 卷。每用户安装包自带 Node.js 运行时。首次引导会准备 herdr-core 和 Claude Code 或 Codex 所需工具。见 [Windows 平台说明](docs/design/windows.md)和[安装包说明](apps/mac/docs/spec/connection.md#windows-朋友版安装包)。 |

在 Windows 上，管理员可通过 UAC 授权注册 S4U 开机计划任务，让后台在登录前启动。标准用户的后台在登录时启动。Windows 派单通过 WorkBuddy 在前台运行，后台派单和多方会诊不可用。见 [Windows 自启与派单说明](docs/design/windows.md)。

## 快速上手

### macOS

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

### Windows

1. 获取 Windows x64 安装 EXE，或按 [Windows 安装包说明](apps/mac/docs/spec/connection.md#windows-朋友版安装包)从仓库构建。运行安装器，然后从开始菜单打开 Heya。
2. 在首次引导中选择 Claude Code 或 Codex，按提示完成工具安装、账号配置和试发。桌面 App 会连接并配对本机后台。见 [Windows 桌面首次引导](apps/mac/docs/spec/connection.md#windows-桌面首次引导)。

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
