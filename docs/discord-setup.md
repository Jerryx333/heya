# Discord 私聊设置

审批按钮无需额外权限或特权 intent，沿用下面的私聊配置即可。

1. 在 [Discord Developer Portal](https://discord.com/developers/applications) 选择 **New Application**，创建应用，然后进入 **Bot** 页面创建机器人（新应用可能自动创建）。给机器人设置名称。
2. 本适配器只请求 `DirectMessages` intent 和 `Partials.Channel`，不请求任何服务器 intent。**Privileged Gateway Intents 全部保持关闭**，包括 Message Content Intent：Discord 会提供发给机器人的私聊内容，无需该特权。heya 不处理服务器或群聊消息，也不需要管理员权限。
3. 在 Bot 页面选择 **Reset Token** 并复制 token。它是机器人的登录凭据，不是 Application ID、Public Key 或 Client Secret。不要把它放进配置文件、命令参数、聊天或仓库。
4. 在 macOS 打开「钥匙串访问」，在登录钥匙串中新增密码项目：钥匙串项目名称为 `heya-discord`，账户名称可用 `heya`，密码填机器人 token。用 GUI 输入可避免 token 留在 shell 历史或进程参数里。如果此前已创建同名项目，更新其密码。
5. Discord 客户端打开「用户设置 → 高级 → 开发者模式」。点自己的头像或个人资料，选择 **Copy User ID / 复制用户 ID**。这里要填老板个人账号的 ID，不是机器人或应用 ID。
6. 在 `~/.heya/config.json`（或 `HEYA_HOME/config.json`）保留已配置的 `model`，将 `discord` 设置为：

```json
{
  "transport": "discord",
  "ownerUserId": "你的个人用户ID",
  "tokenCommand": ["security", "find-generic-password", "-s", "heya-discord", "-w"]
}
```

也支持 `"tokenEnv": "HEYA_DISCORD_TOKEN"`，但与 `tokenCommand` 必须二选一。首次由 Node 读取钥匙串时，macOS 可能询问是否允许访问；允许运行 daemon 的账户访问该项目。运行账户的登录钥匙串需已解锁。不要手动执行带 `-w` 的读取命令来调试，以免 token 出现在终端。

在 Portal 的 **OAuth2 → URL Generator** 勾选 `bot`，机器人服务器权限保持为空；用链接把机器人加入你用于建立联系的私人服务器（Discord 通常需要共同服务器才能开始私聊）。heya 本身不会订阅或处理服务器消息。从机器人的个人资料打开私聊，使用白名单账号发送文字。若无法私聊，检查共同服务器的私聊隐私设置。

执行 `bin/heya daemon` 后，日志会显示 `Discord ready`。读取失败会指出环境变量名或命令名；认证失败会提示检查 token 并非零退出。重置 token 后记得更新钥匙串项目。断线重连由 discord.js 负责。

M1 只接收在线期间的实时消息，重启后不会补拉历史消息。outbox 会恢复未完成的分片；429 按服务端指定的最早时间退避。超时、连接中断或服务端异常导致发送结果不确定时记录为 `unknown`，不自动重发；4xx（429 除外）记录为永久失败。失败或 unknown 分片只阻挡同一条回复的后续分片（决定 10），其他回复照常发送。人工核查用 `bin/heya outbox list --json` 查看，确认后用 `bin/heya outbox resolve <id> retry|sent|drop` 处理。

## example-mac-a 实际部署（2026-10-12）

token 原件存 1Password「Agent」库条目「heya discord bot（来财）」（ 前在 Bitwarden 的 agent-runtime 文件夹），配置用 `"tokenCommand": ["/Users/example/.local/bin/1pass-use", "get", "heya discord bot（来财）"]` 读取：1pass-use 用登录钥匙串里的 1Password 服务账号令牌，不用解锁、不弹指纹。登录钥匙串 `heya-discord` 留一份副本作备用：已配置 `tokenFallbackCommand`，1Password 读取失败时自动回退登录钥匙串副本；token 仍不可用时 daemon 在进程内退避重试（10、20、40 秒，之后每 60 秒），直到成功。SSH 会话写不了登录钥匙串，写钥匙串要在 example-mac-a 本机终端操作。

## 老板频道

在 `discord.allowedChannelIds` 中加入私人文字频道 ID，并把 `discord.homeChannelId` 设为同一 ID。
启用服务器消息时需打开 Message Content Intent，并给予机器人查看频道、发送消息、添加反应、读取消息历史权限；私聊无需额外权限。
老板频道与私聊共用 root 上下文、长期记忆和工具；对话回复与定时任务回复发回老板频道，审批按钮仍只发老板私聊。
频道成员由老板管理；配置只检查频道在白名单，不能确认只有老板可见。
