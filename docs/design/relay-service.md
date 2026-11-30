# 常驻中转进程（ai.heya.relay， 大改，、）

**状态：已实现，待评审、实测、用户确认后上线。**和骨架的出入：daemon 一侧的名单收件放在 `src/cloud/roster-inbox.ts`（要加载数据库，不能和常驻进程共用的 `relay/roster-file.ts` 放一起）；常驻进程不另记 `sessions`；已连上但没回响应头的上限取 200 秒（核实过：`/api/ai/once` 最长等模型 180 秒）；朋友版引擎是字节码，没有源码可算指纹，打包时写 `relay-code.json`。这是两份设计比完后合成的结果：设计方 A 是 Claude，设计方 B 是 Codex，评委是 DeepSeek。以 A 为底子，补进 B 的五处做法。用户确认后才照着写。

## 目标与验收

heya daemon 重启时，Heya 手机经中转的连接不断。验收照：

1. 重启时中转不记这台主机掉线，手机会话不断，详情 1.5 秒内读回，页面不出提示。
2. 后台起不来时，请求有期限地报错；后台起来后自动恢复。
3. 备用机接管时让位、交还时恢复，两台不会同时连。
4. 设备的加入、吊销、本机被移出都照旧生效。
5. 新装机和朋友版自带这个服务，只有中转代码改了才重启它。

## 一句话

连中转这件事（WebSocket、手机会话、端到端密钥、隧道转发）整个搬进常驻进程 `heya relay`。这个进程不碰数据库，验签和吊销照旧在 daemon 的 HTTP 里做。

谁连中转只看一把锁 `relay.lock`：

- 常驻进程在跑，就由它连。
- 常驻进程没装或没在跑，daemon 拿到锁自己连。这是退路，代码和现在一样，测试和手动跑 `heya daemon` 都靠它。

名单的交接方式：持锁的一方把每个节点的全量名单写进 `cloud-roster.json`，daemon 读这个文件、用现有的 `applyRoster` 写进库。

## 用法

```ts
// launchd：ai.heya.relay → node <checkout>/src/cli.ts relay（KeepAlive SuccessfulExit=false）
} else if (args.length === 1 && args[0] === 'relay') {
  await (await import('./relay/service.ts')).runRelayService(heyaHome());   // 让位给备用机时返回 → 退出 0
}

// daemon 启动（cli daemon 分支 → daemon()）
const owner = takeRelay(home);                    // 拿到 = 常驻进程不在，daemon 自己连（退路）；拿不到 = 什么都不连
const inbox = new RosterInbox({ home, store, log }); inbox.start();  // 两种情况都读名单文件写库；监听前先读一次
ensureRelayService(home, launchd, now);           // 只在 daemon 是 launchd 的 ai.heya.daemon 时：plist 不在就装；代码指纹变了就 kickstart -k ai.heya.relay
```

`heya daemon restart --if-idle` 只重启 ai.heya.daemon。在那一两秒里：

- 常驻进程照旧在线，手机会话和密钥都在。
- 隧道来的请求遇到 ECONNREFUSED，每 100ms 重发一次，最多重发 15 秒，新 daemon 一监听就接上。
- `/api/events` 断开后，手机在同一个会话上重开。
- 断开时还没收到回应的 GET，手机重新签名再发一次（这是第一轮已上线的改动）。

时间预算（推算，上线后实测）：旧进程退出约 0.6 秒，加上新进程开始监听约 0.7 秒，合计约 1.3 秒。

## 类型和签名（函数体留空）

```ts
// src/relay/owner.ts —— 谁连中转：整个系统只有这一个判断
export type RelayOwner = { release(): void };
/** 非阻塞。同一台 Mac 同一时刻只有一个进程持有（SQLite 独占锁，同 daemon/lock.ts）。 */
export function takeRelay(home: string): RelayOwner | undefined { throw new Error('not implemented'); }
/** 常驻进程用：拿不到就每 500ms 再试（daemon 在走退路时，等它下次重启让出来）。 */
export function waitForRelay(home: string, signal: AbortSignal): Promise<RelayOwner> { throw new Error('not implemented'); }

// $HEYA_HOME/relay-service.json：常驻进程写（0600，原子写），daemon 和 heya status 读；只做诊断，不当锁用
export type RelayServiceState = {
  pid: number; startedAt: number; code: string;
  links: { node: string; state: 'connecting' | 'ready' | 'down' | 'yielded'; notBefore: number }[];
  sessions: number;
};
/** 常驻进程实际 import 闭包里全部源文件的 sha256（按路径排序）。
 *  同一个闭包还用来做边界检查：不得包含 store/index.ts、core/、agent/、channels/discord/。 */
export function relayCode(entry?: string): { code: string; files: string[] } { throw new Error('not implemented'); }

// src/relay/links.ts —— 从 channels/app/relay-links.ts 搬来，去掉 store
export type RosterSink = (node: string, devices: RosterEntry[]) => void;
export class RelayLinks {
  constructor(options: { home: string; port: number; config: AppConfig['relay']; log: (line: string) => void;
                         roster: RosterSink; onReplaced: (node: string) => void; webSocket?: WebSocketFactory }) {}
  start(): void {}
  checkCloud(): void {}                 // cloud.json 变了就重连
  heard(now: number): void {}           // noteCloudContact，只在有连接是好的时候写
  /** 被顶掉（B）：所有节点一起停，notBefore = now + 60s。这个时间单独记，不经过普通退避的 30 秒上限
   *  （修现有毛病：replaced 实际只等 24–36 秒）。 */
  yieldAll(now: number): void {}
  states(): RelayServiceState['links'] { throw new Error('not implemented'); }
  stop(): void {}
}

// src/relay/roster-file.ts —— 名单交接
// $HEYA_HOME/cloud-roster.json：{ v: 1, device: string, nodes: { [node]: { seq: number; at: number; devices: RosterEntry[] } } }
/** 先写临时文件再 rename。只有持锁的一方写；device 换了（重新入网）就整份重写。 */
export function writeRoster(home: string, device: string, node: string, devices: RosterEntry[], now: number): void { throw new Error('not implemented'); }
/** daemon 里运行：看到某节点的 seq 变新，并且 device 等于当前 cloud.json 的设备，就调 applyRoster。
 *  吊销照旧不可逆（墓碑在库里，applyRoster 现在就是这么做的）。
 *  吊销晚到的上界：daemon 在跑时 ≤ 1 秒；daemon 不在时没有请求能过验签，下次启动先读一次再监听。 */
export class RosterInbox {
  constructor(options: { home: string; store: Store; log: (line: string) => void; everyMs?: number }) {}
  start(): void {}
  stop(): void {}
}

// src/cloud/identity.ts 加（B）：本机被吊销时写 cloud.json，先重读，还是同一台设备才写。
// 免得旧连接的吊销盖掉刚重新入网的新身份（现在 connector 是拿内存里的旧身份整份写回）。
export function markRevokedIfSame(path: string, device: string): boolean { throw new Error('not implemented'); }

// src/channels/app/relay.ts（改）：转发的期限（B）
//   daemon 没在监听（ECONNREFUSED）：从请求进来起最多 15 秒，按单调时钟算，重试不重新计时。
//   已连上但一直没回响应头：另设一个上限 200 秒（`/api/ai/once` 最长等 180 秒）。
//   SSE 收到响应头后就是长流，不受这两个期限约束。
//   已连上之后出的错一律不重发（请求可能已被处理、nonce 已用掉），只回 stream error。

// src/relay/service.ts —— 常驻进程本体
/** 不变量：
 *  - 启动时把全部模块一次加载完，之后不再 dynamic import。朋友版更新会整包替换 App，
 *    运行中途再加载会拿到新文件。
 *  - 不打开 heya.db，不读模型配置；config 只取 app 那一段，其余配置写错也不影响连中转。 */
export async function runRelayService(home: string, deps?: { webSocket?: WebSocketFactory; now?: () => number; ssh?: Spawn }): Promise<void> {
  // 1. yieldToStandby(home) 为真 → return（退出 0，launchd 不再拉起）
  // 2. owner = await waitForRelay(home)
  // 3. links = new RelayLinks({ roster: writeRoster…, onReplaced: () => { links.yieldAll(now); checkStandbyAsync() } })
  //    checkStandbyAsync：异步 ssh 查接管标记。标记在 → 照 stepAside 让位、停掉连接、return（退出 0）；
  //    标记不在 → 到 notBefore 后照常重连。
  //    （不选 B 的「一直让位直到有人明确恢复」：误顶一次就会永远离线。真正的接管靠标记，交还后 daemon 起来时会重新起它。）
  // 4. 每秒写 relay-service.json；每 5 秒调一次 checkCloud 和 heard
  // 5. 收到 SIGTERM：links.stop()、owner.release()、退出 0
  throw new Error('not implemented');
}

// src/relay/install.ts —— 装和升级，daemon 启动时调
export type Launchd = { installed(label: string): boolean; install(label: string, plist: string): void; kickstart(label: string): void };
export function ensureRelayService(home: string, launchd: Launchd, now: number): 'installed' | 'restarted' | 'ok' | 'skipped' { throw new Error('not implemented'); }
```

## 模块和现有文件

| 模块 | 管什么 | 谁调 |
| --- | --- | --- |
| `src/relay/service.ts` | 常驻进程：让位、拿锁、起连接、写状态、被顶掉时复查 | `heya relay` |
| `src/relay/links.ts` | v1 和云账号各节点的连接，cloud.json 变了就重连，整组让位 | service；daemon 的退路 |
| `src/relay/owner.ts` | relay.lock、状态文件、代码指纹和闭包 | service、daemon、status、边界检查 |
| `src/relay/roster-file.ts` | 名单文件的写（持锁一方）和读后写库（daemon） | links 的回调；daemon |
| `src/relay/install.ts` | 装 plist、按代码指纹重启常驻进程 | daemon 启动时 |
| `src/channels/app/relay.ts` | 留着；加上转发期限、replaced 回调 | links |
| `src/cloud/connector.ts` | `store`、`attach` 换成 `onRoster` 回调；本机被吊销时改用 `markRevokedIfSame` | links |
| `src/channels/app/relay-links.ts`、`src/daemon/early-links.ts` | 删。退路改成 daemon 拿到锁时直接用 `relay/links.ts` | — |
| `src/daemon/launchd.ts`、`src/setup/index.ts` | 加 `renderRelayAgent`，setup 在有 `config.app` 时装它 | setup、install |
| `scripts/relay-boundary.ts`（新，接进 `npm run typecheck`） | 用 `relayCode()` 的闭包查边界 | typecheck |

追一条手机请求：`relay/service.ts` → `channels/app/relay.ts` → daemon 的 HTTP，三个文件。

## 存储和进程之间

进程之间只靠一把锁、两个文件和本机端口：

- 锁 `relay.lock`；
- 名单文件 `cloud-roster.json`：只有持锁的一方写；
- 状态文件 `relay-service.json`：只做诊断；
- 本机端口 `app.port`。

没有控制通道，原因是：

- B 的控制通道是为了「重启前先暂停转发、等手上的请求做完」。这不会让重启更快。
- 重启时正在处理的写请求，现在也是回 stream error，手机会显示失败。
- 断开时还没收到回应的 GET，手机已经会重新签名再发。

写文件的有三处，各自只有一个写入方：

- `cloud-roster.json`：只有持锁的一方写。
- `cloud.json` 的 revoked：只有持锁的一方写，而且是先重读、确认还是同一台设备才写。入网、退出照旧由 CLI 写。
- `cloud-seen.json`：只有持锁的一方写。

## 部署

- **launchd**：
  - 常驻进程的 Label 是 ai.heya.relay，参数为 `node <checkout>/src/cli.ts relay`；
  - 日志写到 `$HEYA_HOME/logs/relay.{out,err}.log`，只记事件、节点、耗时和计数，不记请求头、正文、签名和密钥。
- **升级**：
  - daemon 每次启动都比一次 `relayCode().code` 和状态文件里的 code，不一样就 kickstart 常驻进程，那一次手机会断一下。
  - 只改了 daemon 的代码时，指纹不变，常驻进程不动。
- **朋友版**：
  - Go 那边不用改，daemon 第一次启动时用 `ensureRelayService` 装上。
  - 不选 B 的「单独的不可变运行目录，另带一份 Node」：靠一次加载完、不再 dynamic import，再加上指纹不同就重启，已经够用。
- **冷备**：
  - 常驻进程启动前照 standby.json 先查一次。
  - 私有仓库的 standby.sh（实现后核对过：命令只有 sync、secrets、takeover、handback、handover，主机这边的接回是 takeover 里的 reclaim）：
    - 主机交出（handover）时连 ai.heya.relay 一起停；
    - 交出失败退回、接回（reclaim）、交还（handback）都是重新起 ai.heya.daemon，daemon 起来后发现常驻进程没在跑就启动它；
    - 同步和 `heya migrate export` 都不带 relay.lock、relay-service.json、daemon-stopped-at。
  - 主机的 standby.json 的 stop 列表加上 ai.heya.relay，daemon 让位时它跟着停。
  - 备用机上跑的是 ai.heya.standby-daemon，不装常驻进程，由 daemon 自己连中转，所以没有 ai.heya.standby-relay。
  - 常驻进程自己让位时不卸载自己（卸载自己会卡住，直到被 launchd 强制杀掉），直接退出 0，launchd 就不会再拉起它。
- **上线**：第一次上线时手机会断一次（连接从 daemon 交给常驻进程），这是计划内的，不算回归。

## 否掉的方案

1. **常驻进程直接写库**：写库要加载 Store 和迁移，常驻进程就会跟着 daemon 的改动重启。
2. **控制通道加暂停排空**（B）：理由见上。
3. **不可变运行目录，另带一份 Node**（B）：理由见上。
4. **持久让位，直到有人明确恢复**（B）：理由见 service.ts 的注释。
5. **在常驻进程里累积合并名单、记墓碑**（B）：墓碑已经在库里，每个节点的全量名单交给现有的 `applyRoster` 就行。
6. **让中转服务器缓存会话**：要改另一个仓库的协议。
7. **只调启动顺序**：保不住进程内存里的密钥。

## 崩溃、启动顺序和残余风险

| 情形 | 结果 |
| --- | --- |
| 常驻进程崩溃 | launchd 拉起，手机断一下，和现在一样 |
| daemon 崩溃或起不来 | 常驻进程照旧在线，请求 15 秒后报错，后台起来后自动恢复 |
| 先起 daemon 后起常驻进程 | daemon 走退路；常驻进程等锁，daemon 下次重启时接手（只在第一次装上时发生） |
| 同一台起了两个常驻进程 | 第二个一直等锁 |
| 两台 Mac | 靠接管标记；被顶掉时整组停 60 秒，同时异步复查标记 |

残余风险：网络断成两半时，或者强制接管的那一刻，两台之间最多互相顶掉一次。中转协议里没有所有权租约，严格互斥做不到。这是原来冷备就有的边界，本单不改。

## daemon 的中转专用口

macOS/Linux 上，relay 服务和云账号连接器优先用 `$HEYA_HOME/run/app-relay.sock`，两条转发路径都发 `x-forwarded-for: heya-relay`。daemon 持有实例锁后才清理残留套接字并开启专用口。新建 `run` 目录权限为 0700；已存在且归当前用户的目录收紧为 0700，不归当前用户的不开口。开口前清掉崩溃残留的 `.r*` 暂存目录。套接字权限为 0600，关停只清理仍与创建时同一 inode 的套接字。TCP 主口和专用口共用连接上限、HTTP 处理和关停流程。

只在专用口还未建连时回退 TCP（任何建连错误都算，如 `ENOENT`、`ECONNREFUSED`、`EACCES`：没连上就说明请求没送出）；之前某次尝试迟到的错误不再触发重发。TCP 拒绝建连时按原 100 毫秒节奏重试，下一次重新尝试专用口，整个过程沿用从请求到达起算的单调时钟预算。建连后的错误、超时和 HTTP 响应均按原语义处理。目录检查失败、路径过长或无法开专用口时 daemon 继续服务 TCP，日志记录原因。Windows 继续走 TCP。
