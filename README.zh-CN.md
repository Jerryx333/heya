<p align="center"><img src="apps/desktop/resources/icon.png" alt="Heya" width="144"></p>
<h1 align="center">Heya</h1>
<p align="center"><strong>把编码 agent 组织成一支队伍。</strong><br>在自己的电脑上运行的 AI agent 编排工具。</p>

<p align="center">
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/License-Apache--2.0-2563eb?style=flat"></a>
  <img alt="macOS, Windows, iOS, Android" src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20iOS%20%7C%20Android-475569?style=flat">
  <img alt="Node.js ≥ 22.19" src="https://img.shields.io/badge/Node.js-%E2%89%A522.19-15803d?style=flat">
  <img alt="Claude Code and Codex" src="https://img.shields.io/badge/Agents-Claude%20Code%20%2B%20Codex-7c3aed?style=flat">
</p>

<p align="center"><a href="#快速上手">快速上手</a> · <a href="#文档">文档</a> · <a href="README.md">English</a> · <a href="#参与贡献">参与贡献</a></p>

## 为什么用 Heya

| 亮点 | 能做什么 |
| --- | --- |
| **让 agent 各司其职** | 让 Claude Code、Codex 或 Antigravity CLI（`agy`，Mac）主导，按工具、账号和模型分配修改、评审与调研。使用 Antigravity 时，请安装 Google 官方 CLI，并用自己的 Google 账号登录。 [详情](docs/design/seats.md) |
| **派单与交叉评审** | 配置 aiw 后，把工作派给合适的 agent，再请另一家模型供应商的 agent 做只读评审。 [详情](src/team/task-pick.ts#L95-L135) |
| **审批危险操作** | 工具调用命中已配置的守卫规则时，暂停等待你审批。 [详情](docs/design/core.md#审批) |
| **中断后接着做** | 从保存的任务状态继续，herdr-core 独立于后台托管 agent 会话。 [详情](docs/design/core.md#存储与崩溃续跑) |
| **安排定时任务** | 安排一次性任务，或按周期发送指令，例如每个工作日运行一次。 [详情](docs/spec/tasks.md) |
| **跨电脑和设备跟进** | 把任务交给另一台已连接的电脑，在 macOS 或 Windows 跟进，配置云端中转后也可用 iPhone 或 Android 跟进。 [详情](docs/spec/computers.md) |

## 工作原理

```mermaid
flowchart TD
    Desktop["Heya 桌面 App (macOS / Windows)"] --> Backend["Heya 后台"]
    Mobile["Heya 手机 App (iOS / Android)"] --> Backend
    Backend --> Runtime["herdr-core"]
    Runtime --> Lead["主导 (Claude Code / Codex)"]
    Lead --> Dispatch["aiw"]
    Dispatch --> Worker["执行 agent"]
    Dispatch --> Reviewer["只读评审 agent"]
```

手机 App 通过已配置的 Heya 云端中转连接后台。herdr-core 托管主导 agent 的会话，aiw 负责向执行与评审 agent 派单。

## 快速上手

### macOS

按下方步骤从源码启动时，需要一台能常开的 Mac，安装 Git 和 Node.js 22.19 或更新版本（含 npm）。安装 herdr-core，并登录 Claude Code 或 Codex。后台的 LaunchAgent PATH 须能找到对应命令。见[部署指南](docs/deploy.md)。

1. 克隆仓库并复制起步配置。

   ```sh
   git clone https://github.com/Jerryx333/heya.git heya
   cd heya
   npm ci
   mkdir -p -m 700 ~/.heya
   cp -n deploy/config.app-only.example.json ~/.heya/config.json
   ```

2. 配置并启动后台。示例默认使用 Claude Code。使用 Codex 时，把 `agent.kind` 改为 `"codex"`。如果 herdr-core 装在 `~/.local/bin/herdr-core` 以外的位置，设置 `agent.hcBin`。如果服务的 PATH 找不到助手命令，设置 `launchd.path`。只用 Heya App 和已登录的助手命令时，可参考内置初始化流程，把示例的 `model` 段替换为 `{"provider":"faux","responses":["请在 Heya App 中发起任务。"]}`。如需接入模型 API，见[部署指南](docs/deploy.md)。

   在终端检查主机，安装并启动 LaunchAgent。首次安装时，第一次检查可能会提示服务尚未安装。

   ```sh
   bin/heya doctor
   bin/heya setup --start
   bin/heya doctor
   ```

3. 在同一台 Mac 上打开 Heya，连接本机后台并发起一个任务。Mac App 会自动发起配对。如果运行的是从源码构建的桌面版，启动时将 `HEYA_MAC_REPO` 指向当前检出的仓库。手动配对时，运行 `bin/heya app pair --local`，把一次性配对串粘贴到 Mac App，再在终端确认指纹一致。直接运行不带参数的 `bin/heya app pair` 会显示手机登录提示。见[桌面连接说明](apps/desktop/docs/spec/connection.md)。

<details>
<summary>Windows 安装</summary>

需要 Windows x64 电脑和用于保存 Heya 状态的本机 NTFS 卷。每用户安装包自带 Node.js 运行时。首次引导会准备 herdr-core 和 Claude Code 或 Codex 所需工具。见 [Windows 平台说明](docs/design/windows.md)和[安装包说明](apps/desktop/docs/spec/connection.md#windows-朋友版安装包)。

1. 获取 Windows x64 安装 EXE，或按 [Windows 安装包说明](apps/desktop/docs/spec/connection.md#windows-朋友版安装包)从仓库构建。运行安装器，然后从开始菜单打开 Heya。
2. 在首次引导中选择 Claude Code 或 Codex，按提示完成工具安装、账号配置和试发。桌面 App 会连接并配对本机后台。见 [Windows 桌面首次引导](apps/desktop/docs/spec/connection.md#windows-桌面首次引导)。

在 Windows 上，管理员可通过 UAC 授权注册 S4U 开机计划任务，让后台在登录前启动。标准用户的后台在登录时启动。Windows 派单通过 WorkBuddy 国内版在前台运行，后台派单和多方会诊不可用。见 [Windows 自启与派单说明](docs/design/windows.md)。

</details>

<details>
<summary>可选组件</summary>

- **默认守卫规则包**会对常用的消息发送、凭据读取和个人资料原文查看命令要求审批。设置 `agent.guard.pack` 为 `false` 可关闭整包，也可在 `agent.guard.disabled` 中列出要关闭的规则 ID。同 ID 的自定义规则替换默认规则。 [规则 ID](docs/oss-configuration.md#默认守卫规则包)
- 打包时加入可选派单组件的 macOS 版本内置 **agent-use**。通过 **aiw**，可以把任务派给 Codex、Claude Code、OpenCode（免费的 Zen 模型，无需登录）、pi / omp（用你自己配置的模型）、WorkBuddy 国际版和国内版，以及 Qoder。两个版本的 WorkBuddy 都要另装腾讯官方 CodeBuddy CLI 并自行登录。国内版可选只在夜间免费时段运行。Qoder 要另装官方 `qodercli` 并自行登录。需要账号和额度时，用的都是你自己的。 [agent-use](https://github.com/Jerryx333/agent-use) · [aiw](https://github.com/Jerryx333/aiw)
- **云端中转**默认使用官方中国大陆节点 `https://heya.hiyinni.cn` 和海外节点 `https://relay.hiyinni.com`。官方云中转可免费试用，注册时激活码可选，试用结束后需用免费的激活码激活。各端都可[改用自建节点或关闭云端中转](docs/oss-configuration.md)。独立的主机中转可通过 `app.relay.url` 配置，见[部署指南](docs/deploy.md)。

</details>

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| [`src/`](src/) | 后台、命令行、助手会话、消息通道和状态存储 |
| [`apps/desktop/`](apps/desktop/) | Mac 和 Windows 桌面客户端 |
| [`apps/ios/`](apps/ios/) | iPhone 客户端 |
| [`apps/android/`](apps/android/) | Android 客户端 |
| [`docs/`](docs/) | 规格、设计和运维指南 |
| [`skills/`](skills/) | 助手技能 |
| [`store/`](store/) | 技能目录和打包的技能 |

## 文档

- [系统规格](docs/spec.md)和[设计索引](docs/design.md)
- [部署指南](docs/deploy.md)和[故障排查](docs/troubleshooting.md)
- [App API](docs/app-api.md)
- [多家 AI 分工](docs/multi-ai.zh-CN.md)
- [可选人设模板](examples/persona/README.zh-CN.md)
- [默认守卫规则包](docs/oss-configuration.md#默认守卫规则包)
- [Mac 规格](apps/desktop/docs/spec.md)、[iOS 规格](apps/ios/docs/spec.md)和 [Android 构建说明](apps/android/README.md)

## 参与贡献

先看对应规格，把修改集中在相关范围内，并在拉取请求里附上复现或验证步骤。运行 `npm run typecheck` 和相关离线测试。

## 许可证

Apache-2.0。见 [LICENSE](LICENSE) 和 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
