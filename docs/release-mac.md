# 在 GitHub Releases 分发 Mac 安装包

这个流程为 Apple 芯片 Mac 生成 `Heya-<版本>-<提交短哈希>.dmg`、SHA-256 校验文件和 Release 说明。说明取桌面端 `CHANGELOG.md` 的对应版本。GitHub 草稿上传安装包和校验文件，公开发布由维护者在 GitHub 上审核后操作。

## 准备源码和工具

- 在 Apple 芯片 Mac 上准备 Xcode 命令行工具（含 `xcrun notarytool`）、Go（版本见 `apps/desktop/go.mod`）和 Node ≥ 22.19，然后运行 `npm ci`。
- 更新并提交 `apps/desktop/mygo.json`、`main.go` 的版本与桌面端 `CHANGELOG.md` 对应段落。脚本按当前 HEAD 的已提交源码打包，选择 `v<版本>`，构建前检查本地和 `origin` 均无该 tag。
- 英语插件可选。未设 `ENGLISH_LEARN_DIR` 时，默认源码目录不存在就提示并继续打包。要带插件，可将变量指向已提交的源码仓库，确保 `node/main.ts` 和 `node/starter/*.json` 齐备，且 `node/` 没有未提交改动。显式指定无效目录会报错。

## 本机试用与草稿上传

```bash
HEYA_DIST_SIGN=- HEYA_NOTARIZE=0 apps/desktop/scripts/release-github.sh
```

默认模式也可写成 `--dry-run`。它查询远端 tag、生成和校验 DMG、写出说明与校验文件。进入输出目录后，用 `shasum -a 256 -c Heya-<版本>-<短哈希>.dmg.sha256` 核对文件。

临时签名包只供本机试用，脚本会拒绝上传。用访达将 Heya 拖进「应用程序」再打开。若系统提示无法验证开发者，确认包是自己打的且哈希一致后，到「系统设置 → 隐私与安全性 → 仍要打开」，确认仅放行这次试用的 App。正式包也应核对哈希。遇到文件损坏或签名校验失败时重新获取安装包。

上传前，用同一提交的正式签名包完成验证，将该提交推送到目标仓库，并用具有仓库写权限的 GitHub CLI 登录。在配置好正式签名与公证后，显式运行 `apps/desktop/scripts/release-github.sh --publish`，脚本会重新打包并创建 draft release。

## Apple 签名与公证

签名需要 Apple Developer Program 签发的 **Developer ID Application** 证书及其私钥。公证可用 App Store Connect 团队 API 密钥，或有权限的 Apple ID、应用专用密码与 Team ID。后者请先用 `xcrun notarytool store-credentials` 的交互提示配置 profile。证书、密钥和密码文件均保存在仓库之外。

| 环境变量 | 用途 |
| --- | --- |
| `HEYA_DIST_SIGN` | Developer ID Application 签名身份全名。未设时自动查找。设为 `-` 使用临时签名，并自动跳过公证。 |
| `HEYA_NOTARIZE` | 默认 `1`，交苹果公证并钉票据。设为 `0` 仅用于试包。 |
| `HEYA_NOTARY_PROFILE` | notarytool 已存凭据的 profile 名。 |
| `HEYA_NOTARY_ENV` | profile 不可用时读取的本地配置文件，需提供 `ASC_KEY_ID`、`ASC_ISSUER_ID` 和 `ASC_KEY_PATH`。 |
| `HEYA_SIGN_KEYCHAIN` | 指定签名用的 Keychain 文件。文件存在时脚本会解锁它，并从中读取公证 profile。 |
| `HEYA_SIGN_KEYCHAIN_PASS` | 上述 Keychain 的密码文件路径，权限应限制到当前用户。 |
| `HEYA_NOTARY_WAIT` | 公证等待上限，单位为秒，默认 10800。 |
| `HEYA_DIST_OUT` / `HEYA_BUILD_CACHE` | 产物目录 / Node 下载及构建缓存。默认产物在缓存的 `dist` 子目录。 |
| `HEYA_UPDATE_URL` / `HEYA_UPDATE_KEY` / `HEYA_UPDATE_MIRRORS` | 朋友版更新源、更新签名私钥文件和镜像。GitHub 草稿仅提供手动下载包，工作流无需配置更新源或更新私钥。 |
| `HEYA_REPORT_URL` / `HEYA_REPORT_MIRRORS` | 可选的反馈与崩溃报告服务和镜像。 |
| `HEYA_AGREEMENT_DIR` | 可选的仓库外协议目录，含 UTF-8 的 `zh-Hans.txt` 和 `en.txt`。首行是标题，中文 `版本：<版本>` 与英文 `Version: <版本>` 必须一致，且使用独立于默认协议的版本。条款变更时更新版本。Mac 首屏与 DMG 同时使用这两份文字。未设则使用开源协议。 |
| `HEYA_CLOUD_NODES` | 可选的账号节点构建配置。 |

## GitHub Actions 手动运行

在 Actions 选择 **Draft Mac release**，从可信分支运行。工作流使用 `macos-14` Apple 芯片 runner，校验架构后打包。如需打包英语插件，同时配置仓库 Variables `ENGLISH_LEARN_REPOSITORY`（`owner/repo`）和 `ENGLISH_LEARN_REF`（完整提交 SHA）。私有英语插件仓库还需要下表的只读凭据。

| GitHub Secret | 内容 |
| --- | --- |
| `MACOS_CERT_P12_BASE64` | 导出的 Developer ID Application 证书和私钥组成的 PKCS#12，Base64 编码。 |
| `MACOS_CERT_PASSWORD` | 导出 PKCS#12 时设置的密码。 |
| `ASC_KEY_ID` | App Store Connect 团队 API key ID。 |
| `ASC_ISSUER_ID` | 对应的 issuer ID。 |
| `ASC_KEY_P8_BASE64` | App Store Connect API 私钥 `.p8`，Base64 编码。 |
| `ENGLISH_LEARN_READ_TOKEN` | 私有英语插件仓库的只读 token，公开仓库可省略。 |

工作流用临时 Keychain 签名、保存 notarytool profile，退出时清理 Keychain 与临时凭据。草稿上传用 GitHub 提供的 `GITHUB_TOKEN` 和 `contents: write` 权限。若公证超过等待上限，先按日志的提交号查看苹果处理结果。
