<p align="center"><img src="apps/desktop/resources/icon.png" alt="Heya" width="144"></p>
<h1 align="center">Heya</h1>
<p align="center"><strong>Turn your coding agents into a team.</strong><br>AI agent orchestration on your own computer.</p>

<p align="center">
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/License-Apache--2.0-2563eb?style=flat"></a>
  <img alt="macOS, Windows, iOS, Android" src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20iOS%20%7C%20Android-475569?style=flat">
  <img alt="Node.js ≥ 22.19" src="https://img.shields.io/badge/Node.js-%E2%89%A522.19-15803d?style=flat">
  <img alt="Claude Code and Codex" src="https://img.shields.io/badge/Agents-Claude%20Code%20%2B%20Codex-7c3aed?style=flat">
</p>

<p align="center"><a href="#quick-start">Quick Start</a> · <a href="#documentation">Docs</a> · <a href="README.zh-CN.md">中文</a> · <a href="#contributing">Contributing</a></p>

## Why Heya

| Highlight | What you can do |
| --- | --- |
| **Give each agent a role** | Let Claude Code, Codex, or Antigravity CLI (`agy`, Mac) lead, and assign implementation, review, and research by tool, account, and model. For Antigravity, install Google's official CLI and sign in with your own Google account. [Details](docs/design/seats.md) |
| **Dispatch and cross-review** | With aiw configured, dispatch work to an eligible agent and get a read-only review from another model provider. [Details](src/team/task-pick.ts#L95-L135) |
| **Approve sensitive actions** | Pause tool calls that match configured guard rules until you decide whether to approve them. [Details](docs/design/core.md#审批) |
| **Resume interrupted work** | Resume from saved task state while herdr-core hosts agent sessions independently of the backend. [Details](docs/design/core.md#存储与崩溃续跑) |
| **Put work on a schedule** | Run a one-time job or send instructions on a recurring schedule such as every weekday. [Details](docs/spec/tasks.md) |
| **Work across devices** | Send tasks to another connected computer and follow progress on macOS or Windows, or on iPhone or Android with cloud relay configured. [Details](docs/spec/computers.md) |

## How it works

```mermaid
flowchart TD
    Desktop["Heya Desktop (macOS / Windows)"] --> Backend["Heya backend"]
    Mobile["Heya Mobile (iOS / Android)"] --> Backend
    Backend --> Runtime["herdr-core"]
    Runtime --> Lead["Lead (Claude Code / Codex)"]
    Lead --> Dispatch["aiw"]
    Dispatch --> Worker["Implementation agent"]
    Dispatch --> Reviewer["Read-only review agent"]
```

Mobile apps connect through a configured Heya cloud relay. herdr-core hosts the lead agent’s session, and aiw handles dispatch to implementation and review agents.

## Quick start

### macOS

For the source setup below, use a Mac that can stay on, with Git and Node.js 22.19 or later (including npm). Install herdr-core and sign in to Claude Code or Codex. Make the CLI available on the backend's LaunchAgent PATH. See the [deployment guide](docs/deploy.md).

1. Clone the repository and copy the starter configuration.

   ```sh
   git clone https://github.com/Jerryx333/heya.git heya
   cd heya
   npm ci
   mkdir -p -m 700 ~/.heya
   cp -n deploy/config.app-only.example.json ~/.heya/config.json
   ```

2. Configure and start the backend. It starts with Claude Code. For Codex, set `agent.kind` to `"codex"`. Set `agent.hcBin` if herdr-core is installed outside `~/.local/bin/herdr-core`. Set `launchd.path` if the agent CLI is outside the service's PATH. For an app-only setup using a signed-in CLI, you can replace the sample `model` block with `{"provider":"faux","responses":["Use the Heya app to start a task."]}`, as the built-in initializer does. For API-backed configuration, see the [deployment guide](docs/deploy.md).

   Check the host and install and start the LaunchAgents from your terminal. On a fresh install, the first check can report missing services before setup creates them.

   ```sh
   bin/heya doctor
   bin/heya setup --start
   bin/heya doctor
   ```

3. Open Heya on the same Mac, connect to the local backend, and start a task. The Mac app initiates pairing automatically. If you are running a desktop build from source, set `HEYA_MAC_REPO` to this checkout when launching it. To pair manually, run `bin/heya app pair --local`, paste the one-time string into the Mac app, and confirm the matching fingerprint in the terminal. Running `bin/heya app pair` without a flag prints the phone sign-in instructions. See the [desktop connection guide](apps/desktop/docs/spec/connection.md).

<details>
<summary>Windows setup</summary>

Use a Windows x64 PC with a local NTFS volume for Heya state. The per-user installer bundles the Node.js runtime. First-run setup provisions herdr-core and the required tools for Claude Code or Codex. See the [Windows platform notes](docs/design/windows.md) and [installer guide](apps/desktop/docs/spec/connection.md#windows-朋友版安装包).

1. Get the Windows x64 setup EXE, or build it from this repository using the [Windows installer guide](apps/desktop/docs/spec/connection.md#windows-朋友版安装包). Run the installer and open Heya from the Start menu.
2. Choose Claude Code or Codex in first-run setup and follow the prompts to install tools, configure an account, and send a test message. The desktop app connects and pairs with the local backend. See [Windows desktop setup](apps/desktop/docs/spec/connection.md#windows-桌面首次引导).

On Windows, an administrator can authorize a Task Scheduler boot task (S4U) through UAC, allowing the backend to start before sign-in. Standard accounts start the backend at sign-in. Windows dispatch runs the China edition of WorkBuddy in the foreground. Background dispatch and panel runs are unavailable. See [Windows startup and dispatch](docs/design/windows.md).

</details>

<details>
<summary>Optional components</summary>

- **Default guard pack** requires approval for common messaging, credential access, and personal data disclosure commands. Set `agent.guard.pack` to `false` to turn off the pack or list rule IDs in `agent.guard.disabled`. A custom rule with the same ID replaces the default. [Rule IDs](docs/oss-configuration.md#默认守卫规则包)
- **agent-use** is built into macOS builds that include the optional dispatch components. With **aiw**, you can send tasks to Codex, Claude Code, OpenCode (free Zen models with no login), pi / omp (models you configure), WorkBuddy (international and China editions), and Qoder. For either WorkBuddy edition, install Tencent's official CodeBuddy CLI separately and sign in. The China edition can optionally run only during the free overnight hours. For Qoder, install the official `qodercli` separately and sign in. Each service uses your own account and quota where applicable. [agent-use](https://github.com/Jerryx333/agent-use) · [aiw](https://github.com/Jerryx333/aiw)
- **Cloud relay** defaults to the official nodes in [mainland China](https://heya.hiyinni.cn) and [outside mainland China](https://relay.hiyinni.com). The official cloud relay offers a free trial. An activation code is optional at registration. After the trial, activate with a free code. You can [configure self-hosted nodes or turn cloud relay off](docs/oss-configuration.md). For the separate host relay setting `app.relay.url`, see the [deployment guide](docs/deploy.md).

</details>

## Repository layout

| Path | Contents |
| --- | --- |
| [`src/`](src/) | Backend, CLI, agent sessions, channels, and state storage |
| [`apps/desktop/`](apps/desktop/) | Desktop client for Mac and Windows |
| [`apps/ios/`](apps/ios/) | iPhone client |
| [`apps/android/`](apps/android/) | Android client |
| [`docs/`](docs/) | Specifications, design notes, and operational guides |
| [`skills/`](skills/) | Agent skills |
| [`store/`](store/) | Skill catalog and packaged skills |

## Documentation

- [System specification](docs/spec.md) and [design index](docs/design.md)
- [Deployment guide](docs/deploy.md) and [troubleshooting](docs/troubleshooting.md)
- [App API](docs/app-api.md)
- [Divide work across AI providers](docs/multi-ai.md)
- [Optional persona templates](examples/persona/README.md)
- [Default guard pack](docs/oss-configuration.md#默认守卫规则包)
- [Mac specification](apps/desktop/docs/spec.md), [iOS specification](apps/ios/docs/spec.md), and [Android build notes](apps/android/README.md)

## Contributing

Check the relevant specification, keep changes focused, and include reproduction or verification steps in your pull request. Run `npm run typecheck` and the relevant offline tests.

## License

Apache-2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
