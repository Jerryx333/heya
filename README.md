# Heya

[English](README.md) | [简体中文](README.zh-CN.md)

Heya is an AI agent orchestration tool that runs on your own computer. Use it to coordinate coding agents such as Claude Code and Codex, dispatch work to a suitable agent, get an independent review from another provider, approve sensitive actions, resume interrupted work, and schedule jobs. Follow progress in the Mac, Windows, iPhone, and Android apps.

## What you can orchestrate

- **Connect agents and assign roles.** Use Claude Code or Codex to lead a coding task. Configure seats by tool, account, and model, then assign roles for implementation, review, and research. On macOS, additional connectors include WorkBuddy, Qoder, OpenCode, and Qwen Code. See the [agent catalog](docs/design/agent-catalog.md) and [seat configuration](docs/design/seats.md).
- **Dispatch and cross-review.** With aiw configured, hand work to an eligible seat and ask a read-only reviewer from a different model provider to check the result. Windows supports foreground dispatch to the China edition of WorkBuddy. See [reviewer selection](src/agents/check-suggestion.ts) and [Windows dispatch](docs/design/windows.md#windows-派单2026-11-27-改定-第-4-步).
- **Approve sensitive actions.** Configured guard rules pause matching tool calls for your approval. See [approvals](docs/design/core.md#审批).
- **Resume after a crash.** Heya saves task state so it can resume interrupted work. herdr-core hosts agent sessions separately, so they can keep running while the backend restarts. See [persistent state and recovery](docs/design/core.md#存储与崩溃续跑).
- **Schedule jobs.** Run a one-time job or send instructions on a recurring schedule, such as every weekday. See [scheduled tasks](docs/design/tasks.md).
- **Work across computers and devices.** Send a task to another connected computer and receive progress there or on the originating computer. The desktop app runs on Mac and Windows. With Heya cloud relay configured, sign in on iPhone or Android to follow tasks. See [cross-computer tasks](docs/spec/computers.md), [desktop connection](apps/mac/docs/spec/connection.md), and [cloud configuration](docs/oss-configuration.md).

## Requirements

| macOS | Windows |
| --- | --- |
| For the source setup below, use a Mac that can stay on, with Git and Node.js 22.19 or later (including npm). Install herdr-core and sign in to Claude Code or Codex. Make the CLI available on the backend's LaunchAgent PATH. See the [deployment guide](docs/deploy.md). | Use a Windows x64 PC with a local NTFS volume for Heya state. The per-user installer bundles the Node.js runtime. First-run setup provisions herdr-core and the required tools for Claude Code or Codex. See the [Windows platform notes](docs/design/windows.md) and [installer guide](apps/mac/docs/spec/connection.md#windows-朋友版安装包). |

On Windows, an administrator can authorize a Task Scheduler boot task (S4U) through UAC, allowing the backend to start before sign-in. Standard accounts start the backend at sign-in. Windows dispatch uses WorkBuddy in the foreground. Background dispatch and panel runs are unavailable. See [Windows startup and dispatch](docs/design/windows.md).

## Quick start

### macOS

1. Replace the URL below with the clone URL shown on the repository page. On the host Mac, run:

   ```sh
   git clone '<repository-clone-url>' heya
   cd heya
   npm ci
   mkdir -p -m 700 ~/.pal
   cp -n deploy/config.app-only.example.json ~/.pal/config.json
   ```

2. Open the copied configuration. It starts with Claude Code. For Codex, set `agent.kind` to `"codex"`. Set `agent.hcBin` if herdr-core is installed outside `~/.local/bin/herdr-core`. Set `launchd.path` if the agent CLI is outside the service's PATH. For an app-only setup using a signed-in CLI, you can replace the sample `model` block with `{"provider":"faux","responses":["Use the Heya app to start a task."]}`, as the built-in initializer does. For API-backed configuration, see the [deployment guide](docs/deploy.md).

3. Check the host and install and start the LaunchAgents from your terminal. On a fresh install, the first check can report missing services before setup creates them.

   ```sh
   bin/pal doctor
   bin/pal setup --start
   bin/pal doctor
   ```

4. Open Heya on the same Mac, connect to the local backend, and start a task. The Mac app initiates pairing automatically. If you are running a desktop build from source, set `PAL_MAC_REPO` to this checkout when launching it. To pair manually, run `bin/pal app pair --local`, paste the one-time string into the Mac app, and confirm the matching fingerprint in the terminal. Running `bin/pal app pair` without a flag prints the phone sign-in instructions. See the [desktop connection guide](apps/mac/docs/spec/connection.md).

### Windows

1. Get the Windows x64 setup EXE, or build it from this repository using the [Windows installer guide](apps/mac/docs/spec/connection.md#windows-朋友版安装包). Run the installer and open Heya from the Start menu.
2. Choose Claude Code or Codex in first-run setup and follow the prompts to install tools, configure an account, and send a test message. The desktop app connects and pairs with the local backend. See [Windows desktop setup](apps/mac/docs/spec/connection.md#windows-桌面首次引导).

## Optional components

- **aiw** adds dispatch to configured workers, and **agent-use** connects additional agent providers and adapters.
- **chrome-use** can supply browser integrations, such as an optional browser-based source for work review.
- **Cloud relay** is off in the starter configuration. Configure your HTTPS cloud nodes with `HEYA_CLOUD_NODES` on the backend and Mac client, the iOS build setting of the same name, or the Android Gradle properties `heyaCloudCN` and `heyaCloudINTL`. The phone apps use Heya account sign-in. For the separate host relay configuration using `app.relay.url`, see the [deployment guide](docs/deploy.md). See [optional configuration](docs/oss-configuration.md) for node and packaging settings.

## Repository layout

| Path | Contents |
| --- | --- |
| [`src/`](src/) | Backend, CLI, agent sessions, channels, and state storage |
| [`apps/mac/`](apps/mac/) | Desktop client for Mac and Windows |
| [`apps/ios/`](apps/ios/) | iPhone client |
| [`apps/android/`](apps/android/) | Android client |
| [`docs/`](docs/) | Specifications, design notes, and operational guides |
| [`skills/`](skills/) | Agent skills |
| [`store/`](store/) | Skill catalog and packaged skills |

## Documentation

- [System specification](docs/spec.md) and [design index](docs/design.md)
- [Deployment guide](docs/deploy.md) and [troubleshooting](docs/troubleshooting.md)
- [App API](docs/app-api.md)
- [Mac specification](apps/mac/docs/spec.md), [iOS specification](apps/ios/docs/spec.md), and [Android build notes](apps/android/README.md)

## Contributing

Check the relevant specification, keep changes focused, and include reproduction or verification steps in your pull request. Run `npm run typecheck` and the relevant offline tests.

## License

Apache-2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
