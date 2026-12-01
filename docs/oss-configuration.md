# 开源版可选配置

- Node 与 Mac 的云账号节点通过 `HEYA_CLOUD_NODES` 配置，例如 `cn=https://cloud.example.com,intl=https://relay.example.com`。Node 命令也接受重复的 `--api`。Mac 留空走本机模式。
- iOS 在 `Config/Local.xcconfig` 中配置 `HEYA_CLOUD_NODES`。xcconfig 会把 `//` 当作注释，地址可写为 `https:/$()/cloud.example.com`。设备签名从该文件的 `DEVELOPMENT_TEAM` 或 `scripts/autoresign.sh` 所用的 `ios.env` 读取。
- Android 通过 Gradle 属性 `heyaCloudCN`、`heyaCloudINTL` 设置 HTTPS 节点。移动端云账号登录需要先配置节点。
- Mac 打包使用 `HEYA_UPDATE_URL`、`HEYA_REPORT_URL` 和可选的镜像变量。Windows 打包通过 `HEYA_WINDOWS_UPDATE_BASE` 启用更新。技能商店使用 `HEYA_SKILL_STORE`，派单运行时下载使用 `HEYA_RUNTIME_URL`。
- 打包引擎时可设置 `AIW_REPO` 加入派单工具，或同时设置 `AGENT_USE_REPO` 和 `AGENT_USE_PRIVATE_REPO` 加入适配器。私人技能路径由本机私有配置的 `skillSources` 指定。
- `HEYA_PRIVATE_MARKERS` 接受逗号分隔的私人标识，供打包与内置技能测试检查。提交前与打包检查还会合并 `${HEYA_PRIVATE_MARKERS_FILE:-$HOME/.config/heya/private-markers}` 中的名单，每行一个标识，忽略空行和以 `#` 开头的注释。两处都未配置时名单为空。
