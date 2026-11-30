# Heya

[English](README.md) | [简体中文](README.zh-CN.md)

Heya is a personal AI assistant that runs on your always-on Mac, with apps for Mac, iPhone, and Android to delegate work to coding agents such as Claude Code and Codex, approve sensitive actions, resume work after crashes, and run scheduled tasks across devices.

## What you can do

- **Delegate coding tasks.** Start a task in Heya and follow its progress in a dedicated conversation. The agent runs on your host and works in the project directory.
- **Review sensitive actions.** Configured guard rules pause matching tool calls for your approval.
- **Pick up after a restart.** Heya persists task state and can recover interrupted work. Agent sessions are managed separately by herdr-core, so restarting the backend can leave them running.
- **Schedule recurring work.** Set daily or weekday jobs that send instructions to the assistant at a chosen time.
- **Follow the same work from another device.** Use the local Mac app or connect the iPhone and Android apps through a configured Heya cloud account.

## Requirements

- A Mac that can stay on, with Git and Node.js 22.19 or later (including npm).
- herdr-core for hosting agent sessions. See the [deployment guide](docs/deploy.md) for installation.
- Either Claude Code or Codex, installed and signed in. Make its executable available on the backend's launchd PATH.

The steps below use macOS. The repository also contains a Windows backend, desktop build, setup flow, and startup service. See the [Windows design notes](docs/design/windows.md) for platform-specific details.

## Quick start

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
