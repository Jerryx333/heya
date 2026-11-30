# CLI 的事件流和等待（路 2）设计稿 v2

状态：v1 经 Codex（GPT-6.2）只读评审，6 条必须改已全部采纳，见文末「评审处理」。父，。

## 1. 主人终端用什么凭据连 daemon

结论：**不连 daemon。** `heya events` 和 `heya task wait` 只读打开 `$HEYA_HOME/heya.db` 并轮询；不走 `/api/events`，不新增监听端点（端口、socket），不新造凭据，不拿代理 token 冒充 App 设备签名（`/api/events` 先验设备签名、公钥取自设备记录，`src/channels/app/auth.ts:140-152`）。

依据：`heya.db` 是 WAL（`src/store/index.ts:145`），只读连接和 daemon 写连接可并发。`history`、`task audit` 已经直接开库（`src/cli.ts:299-309,450-472`）。

否掉的方案：

| 方案 | 为什么不选 |
| --- | --- |
| daemon 开 Unix socket + 主人 token 文件 | 代理和主人是同一个 Unix 用户，读得到这个文件，等于没区分；多一个服务端和断线逻辑 |
| 给终端配设备密钥走 `/api/events` | 冒充 App 设备，占每台 2 条的 SSE 名额；那条流是对话事件，不含任务状态变化 |
| 钥匙串 + Touch ID | 能真正区分人和代理，但每次要人在场，脚本里用不了；另开单 |

**安全说法（照实）**：主人和代理靠有没有 `HEYA_AGENT_TOKEN` 区分，和现有 `task audit` 一样，是约定，不是隔离。代理也能直接读库。无 token 且祖先命中代理会话时，命令拒绝访问。本单不增加监听端点，但新增了读任务元数据的入口。另外用 `taskAncestor`（`src/agent/task-ancestor.ts:22-34`）查父进程链：无 token 但祖先进程是活着的代理会话时，按代理处理，减少误判（不是安全边界）。

## 2. 数据从哪来：新增一张由触发器写的变化日志

v1 用纯快照比对，评审指出：查询后达成又在一个采样间隔内失效、关闭后立刻重开（`src/agent/reopen.ts:90-101` 原地改回 `idle`）都会漏。需求要求「查询和订阅之间达成不能漏」，所以改为：

- 新表 `agent_task_changes(id INTEGER PRIMARY KEY AUTOINCREMENT, taskId INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('status','destination','report')), value TEXT NOT NULL, prev TEXT, at INTEGER NOT NULL)`，由 **SQLite 触发器**写入，所以不论哪条代码路径改状态（本机、跨机镜像、重开）都会记一行，和那次修改在同一个事务里：
  - `agent_tasks` 插入，以及 `UPDATE OF status` 且值真变了 → `status`。
  - `agent_task_destinations` 插入或更新 → `destination`（这张表是懒建的，`src/store/task-destinations.ts:19-43`；触发器在建表的同一处一起建，照现有 `task_topic_destination_*` 触发器的写法）。
  - `agent_requests` 插入一条任务回报（`logical='main'`、`replyTo='task:<n>'`、provenance 的 `event='report'`，`src/store/agent-tasks.ts:214-221`）→ `report`，`value` 存 requestId，不存正文。
- 表和触发器由 daemon 的 `Store` 建（写连接）。CLI 只读，找不到这张表就说明 daemon 还没升级到这一版：报错退出 1，提示先重启 daemon。
- daemon 定期删 30 天前的行。清理事务保留已删除的最大 ID。调用方游标小于这个水位时，`events` 发 `reset` 后从水位继续；`wait` 退出 5。
- 跨机任务：只承诺本机库里已镜像到的状态（`src/computers/handoff.ts:257-298`），可能落后；「2 秒」从本机库提交那一刻算。
- 这张日志只记三类变化，不是全库的完整变更日志，文档照此写。`daemon` 起停帧仍是采样（看锁），极快的重启可能看不到，标 `basis:"snapshot"`。

## 3. 输出格式（`--json`，每行一条，`v:1`）

stdout 只写 JSON 行；提示和错误写 stderr。

```jsonc
{"v":1,"type":"hello","at":<毫秒>,"cursor":<日志游标>,"pollMs":250}
{"v":1,"type":"task","basis":"log","id":<日志 id>,"at":<落库毫秒>,"task":12,"field":"status","value":"closed","prev":"idle"}
{"v":1,"type":"task","basis":"log","id":<日志 id>,"at":<落库毫秒>,"task":12,"field":"destination","value":"done","prev":null}
{"v":1,"type":"report","basis":"log","id":<日志 id>,"at":<落库毫秒>,"task":12,"requestId":"task-report:…"}
{"v":1,"type":"daemon","basis":"snapshot","at":<毫秒>,"running":false}
{"v":1,"type":"reset","at":<毫秒>}
{"v":1,"type":"end","at":<毫秒>,"reason":"interrupted|reached|timeout|not-found|closed-without-done|lost|error","code":<退出码>}
```

- `v` 是格式版本：只加字段不升版，改含义或删字段才升；读的一方忽略不认识的 `type` 和字段。
- 不带正文；标题要看用 `heya task list`。所有字符串先过 `redact` 再序列化。
- `end` 只在 stdout 还可写时发；EPIPE 直接退出 0。stdout 有背压时暂停取数。初始快照读成功才发 `hello`，初始错误可直接发 `end`。
- 受限调用方（代理会话）的 `hello` 里 `cursor` 也只是一个数，但看不到别人的行；不另给全库计数。
- 不带 `--json` 时一行一句中文，格式不承诺稳定。

## 4. 命令、语义、退出码

### `heya events [--task <编号>] [--json]`

先发 `hello`，每 250 毫秒读一次日志里 `id > 游标` 的行，直到 Ctrl-C/SIGTERM。`--task` 只输出这个任务和它的子孙任务（`parent` 链，按每一行的任务逐条判定，不只看根）。

### `heya task wait <编号> --until done|closed [--timeout <秒>] [--json]`

语义（固定契约）：

- `closed`：任务进入 `closed` 或 `stopped`。
- `done`：任务用 `heya task end done` 报了本轮去向是 `done`。**只认显式上报**，不认任务页从回报文字推断出来的完成（`effectiveDestination` 的文字分支，`src/agent/task-destinations.ts:45-54`），也不认被作废的：请求行号超过已存 `done` 所记录的 `round` 且未撤回（`currentDestination`，`src/store/task-destinations.ts`，与任务页判断显式去向的规则相同）就算失效。和任务页的口径差别写进文档。

算法：

1. 一个读事务里同时读：日志游标（AUTOINCREMENT 水位，未清理时等于 `MAX(id)`）、任务当前状态、当前存的去向行及是否已失效。这样初始状态和游标属于同一个快照。
2. 已达成 → 退出 0。等 `done` 而任务已是 `closed/stopped` 且没达成 → 退出 4。
3. 否则每 250 毫秒读这个任务 `id > 游标` 的日志行，**按 id 顺序逐条判**：`destination=done` → 0；`status ∈ {closed,stopped}` → 等 `closed` 的退出 0，等 `done` 的退出 4。中间达成又失效、关了又重开，日志里都留有那一行，不会漏。
4. 读事务每轮结束，不长期持有旧快照，不挡 checkpoint。

多个等待者各自只读，互不影响。daemon 重启期间库还在，轮询照常。

### 退出码

| 码 | `task wait` | `events` |
| --- | --- | --- |
| 0 | 达成、Ctrl-C/SIGTERM、EPIPE | Ctrl-C/SIGTERM 正常结束、EPIPE |
| 1 | 用法或初始授权失败、库里没有日志表、启动时打不开库 | 同左 |
| 2 | 超时 | — |
| 3 | 找不到任务；代理会话无权看、锁定任务也报 3，不泄露存在与否 | `--task` 找不到 |
| 4 | 观察到任务关闭（`closed/stopped`）时还没有 `done`（含没有回报就关了） | — |
| 5 | 运行中数据源丢失：`heya.db` 的 `dev+ino` 变了、文件没了、游标已被清理、代理凭据失效、非 BUSY 的读错误 | 同左 |

`SQLITE_BUSY` 不算丢失：`busy_timeout` 设 1 秒，重试受 `--timeout` 总时长约束。必需表缺失和 I/O 错误分开报；可选的懒建表（去向表）缺失当作没有行。

## 5. 权限表

| 命令 | 主人终端（无 token，祖先也不是代理会话） | 主会话（`logical='main'`） | 任务会话 | 其他会话（私密座位、频道等） | 凭据 |
| --- | --- | --- | --- | --- | --- |
| `heya events --json` | 全部任务 | 全部未锁定任务 | 不可以（退出 1） | 不可以 | 文件权限；代理还要有效 token |
| `heya events --task <n> --json` | 可以 | 未锁定任务 | 自己和自己的子孙任务，未锁定 | 不可以 | 同上 |
| `heya task wait <n> …` | 可以 | 未锁定任务 | 自己和自己的子孙任务，未锁定 | 不可以 | 同上 |
| `heya task audit <n> [--json]` | 可以 | 不可以 | 不可以 | 不可以 | 文件权限（现状，`src/cli.ts:452`） |
| 其他已有 `--json` 命令 | 照现状 | 照现状 | 照现状 | 照现状 | 见 `heya help json` 与 [CLI 规格](../spec/core.md#接受---json-的全部命令和现行权限) |

代理 token 的校验照 hook 的做法（`src/agent/hook-server.ts:235-240`）：格式、哈希、会话没结束；**每轮轮询都复查**，会话结束或 token 失效就退出 5。新命令比现行 `history task`（私密任务会话能看所有普通任务，`src/agent/history.ts:117-134`）更窄，这是命令级的限制，文档写明。

## 6. 实现要点

- `src/store/task-changes.ts`：建表、触发器、清理（daemon 侧）。
- `src/agent/task-events.ts`：只读打开、读游标和快照、逐行判定、权限过滤，纯函数为主，便于测。
- `src/cli.ts` 只加接线，帮助文本放 `src/cli-text.ts`；单文件 ≤ 800 行。
- 只读打开：`new DatabaseSync(path, { readOnly: true })`，不经过 `Store`（它会建表），不用 `immutable`；WAL 只读需要 `-shm`/`-wal` 可用，Node v24.22.2 实测在目录可写且只有 heya.db 时，首次 SELECT 会创建 `-shm` 和 `-wal`。
- 每次读都用短事务；`dev+ino` 每轮比一次。

## 7. 测试（离线，`HEYA_HOME` 临时目录）

1. 已经达成（`done`、`closed` 各一）→ 0。
2. 找不到任务 → 3；代理无权 / 锁定任务 → 3。
3. 没有回报就关了，等 `done` → 4。
4. 超时 → 2，且耗时符合 `--timeout`。
5. daemon 重启：子进程 A 用真实 `acquireLock` 持锁并打开库，启动真实 CLI，首次读后 A 退出，B 用同一路径取锁、开库、写入达成，同一个等待进程以 0 退出。
6. 两个等待者同时等同一任务，都以 0 退出。
7. 查询与订阅之间达成：初次读之后写入「done 然后立刻作废」、「关闭然后立刻重开」，都必须被判到。
8. 另一个进程提交状态变化后 2 秒内 `events` 输出那一行（从提交时刻计时）。
9. stdout 每行 `JSON.parse` 通过；机器有 `jq` 时再用 `jq -c.` 跑一遍。
10. 换库（删掉重建 `heya.db`）→ 5；会话结束后代理的 `events` → 5。
11. 输出和 stderr 里没有 token。
12. 帮助和 `docs/spec/core.md` 列出全部 `--json` 命令（含现有帮助漏掉的 `plugins --json` 等）和权限表；加一个测试比对帮助里的 `--json` 命令清单和代码里实际接受 `--json` 的命令。

## 8. 不做

`--until you`；断线重连；改现有命令的 JSON；改 App HTTP API；新的监听端点；全库的完整变更日志。

## 评审处理（Codex v1 评审）

1. 竞态保证不成立 → 改用触发器日志 + 同一事务读游标（第 2、4 节）。退出 4 改名为「观察到关闭时没有 done」。
2. `done` 语义不清 → 固定为「显式 `task end done` 且未被新请求作废」，和任务页口径的差别写明。
3. 回报源写错 → 改为 `agent_requests` 的任务回报插入（触发器）。
4. 权限要逐行 → 第 5 节，逐行判定、每轮复查 token、锁定报 3、不给全库计数。
5. 只读 WAL 和失败契约 → 第 4、6 节。
6. 重启测试 → 第 7 节第 5 条用真实锁的两个写进程。
建议改的三条（安全措辞、跨机只承诺镜像、实现描述）均已采纳。
