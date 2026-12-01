# 开源版可选配置

开源版默认使用官方云账号中转，中国大陆为 `cn=https://heya.hiyinni.cn`，海外为 `intl=https://relay.hiyinni.com`。官方云中转可免费试用，注册时激活码可选，试用结束后需用免费的激活码激活。

- Node 后台、CLI 和 Mac/Windows 桌面端使用 `HEYA_CLOUD_NODES`，例如 `cn=https://cloud.example.com,intl=https://relay.example.com`。启动时设置为 `off` 可关闭云账号中转，桌面端走本机模式；桌面打包时也可通过同一变量设置包内默认值。后台入网后沿用 `cloud.json` 里的节点，切换服务时先退出原账号，再用新节点入网。Node CLI 也接受重复的 `--api` 来指定本次入网的节点。
- iOS 在 `Config/Local.xcconfig` 中设置 `HEYA_CLOUD_NODES`。xcconfig 会把 `//` 当作注释，地址写成 `https:/$()/cloud.example.com`；设 `HEYA_CLOUD_NODES = off` 可关闭。设备签名从该文件的 `DEVELOPMENT_TEAM` 或 `scripts/autoresign.sh` 所用的 `ios.env` 读取。
- Android 通过 Gradle 属性 `heyaCloudCN`、`heyaCloudINTL` 分别覆盖对应的 HTTPS 节点。任一属性设为 `off` 会关闭全部云账号节点。只配置一个自建节点时，另一节点不启用。
- 手机 App 通过云账号连接后台，关闭云账号中转后无法通过这种方式连接。

- Mac 打包使用 `HEYA_UPDATE_URL`、`HEYA_REPORT_URL` 和可选的镜像变量。Windows 打包通过 `HEYA_WINDOWS_UPDATE_BASE` 启用更新。技能商店使用 `HEYA_SKILL_STORE`，派单运行时下载使用 `HEYA_RUNTIME_URL`。
- 打包引擎时可设置 `AIW_REPO` 加入派单工具，或同时设置 `AGENT_USE_REPO` 和 `AGENT_USE_PRIVATE_REPO` 加入适配器。私人技能路径由本机私有配置的 `skillSources` 指定。
- `HEYA_PRIVATE_MARKERS` 接受逗号分隔的私人标识，供打包与内置技能测试检查。提交前与打包检查还会合并 `${HEYA_PRIVATE_MARKERS_FILE:-$HOME/.config/heya/private-markers}` 中的名单，每行一个标识，忽略空行和以 `#` 开头的注释。两处都未配置时名单为空。

Mac 开源安装包使用内置的 Apache-2.0 许可说明和官方云中转服务条款。自定义发行包可通过 `HEYA_AGREEMENT_DIR` 提供仓库外的双语协议，供首屏和 DMG 使用。变量未设时使用开源协议。文件格式见 [Mac 发布文档](release-mac.md)。

## 默认守卫规则包

启用 Heya 的 AI 会话（config.json 配了 agent）后，以下规则默认要求审批。规则 ID 可用于关闭单条默认规则。

| 规则 ID | 要审批的操作 |
| --- | --- |
| `mail-send` | 发送、回复、转发、删除或移动邮件 |
| `message-send` | 带 `--yes` 发送短信或 iMessage |
| `discord-send` | 发送 Discord 消息、调用发送 Webhook 或发布论坛帖子 |
| `wechat-send` | 发送微信消息 |
| `feishu-send` | 发送、回复、转发飞书消息或调用消息写入 API |
| `feishu-chat-admin` | 创建飞书群、修改成员或群设置、删除消息 |
| `bitwarden-read` | 读取 Bitwarden 凭据或使用凭据运行命令 |
| `onepassword-read` | 读取 1Password 凭据或使用凭据运行命令 |
| `profile-reveal` | 查看未打码的个人资料 |

在 `config.json` 的 `agent.guard` 中设置 `"disabled": ["mail-send"]` 可关闭该条默认规则，设置 `"pack": false` 可关闭整包。核心规则和自定义规则仍生效。未知的 `disabled` ID 会导致启动报错。若 `rules` 或 `rulesFile` 定义了同 ID 的规则，使用自定义规则。修改后重启后台。
