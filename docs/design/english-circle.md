# 一起练英语：同伴和自建课程

先比了两份设计：A 是 Claude 写的，B 是 codex-sol 写的；评委 DeepSeek 盲评。我和评委都选 A 做底子（我打的分 A 25 / B 22，评委 26 / 22）。下面是合成后的骨架，等于实现时要遵守的合同。原稿在任务目录 674/design-{a,b}.md。

## 要做到什么（确定的五条）
1. 每个人可以自己建课：贴一段英文，或者说一个场景，由他自己 Heya 里配的 AI 拆成句子，配好中文和积木。新人先给一套入门课；老板的 Gema 课照旧。
2. English 页显示别人的四样：今天练了几句、连续几天、在不在线、是不是正在练。只给数字和状态，不给内容。
3. 有人开始练时提醒我。同一个人一天最多提醒一次，可以关掉。
4. 有「不让别人看到我」开关。开了以后别人看不到我，我照样能看别人。
5. 所有用邀请码的账号互相都能看到。不做加好友、排行和比赛。

隐私口径（采纳 B 的说法）：课程只存在本人电脑上，只会发给本人的 AI 和本人的手机，不进同伴服务，也不进日志和崩溃报告。同伴服务只收白名单里的几个整数和昵称。

## 形状
- **插件不直接连云端。** 插件在正常回包里加一个 `X-Heya-Signal` 头，里面只有整数。heya 的通用转发器解析这个头，解析不了就整条丢掉；然后由 heya 用主机的云身份签名，上报给云端。出站路径上只有整数，课程内容在类型上就发不出去。
- **云端加一个通用的 circle 模块，不认识「英语」。**
  - 资料（昵称、隐身）写进 ops 日志，两个节点同步。
  - 活动（正在练、今天几句、连续几天）放在每个节点的内存里，同时转发给对端。
  - 在线＝English 页开着且最近 5 分钟有键鼠操作。英语页在前台时每 30 秒拉一次同伴列表，heya 转发时带 here=1，云端记下「在场」，90 秒没有新的就算离线。Mac 每次都带 idle=<空闲秒数>，空闲 ≥300 秒或锁屏时再带 away=1，heya 转发成 here=2。云端 here、away、input 三个时间都只往前走（合并取最大，转发乱序也一样）：here 比 away 新且在 90 秒内算在线，away 不比 here 旧且在 90 秒内算离开（变离开的那次轮询当场生效，不等旧 here 过期）；input＝收到时间减 idle，就是 seen，空闲那几分钟的轮询不推进它。读不到空闲数据就不带 idle、当有操作，不误判离开。睡眠或关掉英语页照旧不再上报，变离线。heya 后台每分钟拉的那次用 here=0（不算在场）；常驻连接、开着 Heya 别的页都不算在线。
- **提醒由收件人自己的 heya 判断。** 每分钟拉一次同伴列表，看到某人的 active 从 0 变成 1，并且这人今天还没提醒过，就发一条。
  - 老板的两台 Mac 是冷备，同一时间只有一个 heya 守护进程在跑（`src/daemon/standby.ts`，推断不会两台各提醒一次）。
  - 朋友在两台 Mac 上登同一个账号时可能各提醒一次。这种情况先接受，写进已知限制。
- **朋友用的英语插件是 Node 写的，编成字节码随 dmg 一起装**（第二期）。Gema 那条流水线还是 Python，只在老板机器上跑，往同一个数据目录写文件。

## 分两期
- **第一期，同伴功能先跑通，老板和测试账号能互相看到。**
  - 云端：加 circle。
  - heya：加信号头解析、上报、同伴接口、收件人提醒。
  - Python 版 sample-language-plugin：回包里加信号头，加 completionID 去重。
  - Heya 两端：同伴栏和三项设置。
- **第二期，朋友也能练、能建课。**
  - heya：随包插件的起停，以及给插件用的 `ai.once`。
  - sample-language-plugin/node：练习、入门课、建课。
  - Heya 两端：建课页。
  - 打包：build-dist 把插件带进 dmg，firstrun 写好插件配置。

## 调用示例
```text
Heya 进 English 页        GET /api/circle?app=english
  → {me:{key,name,hidden,named}, peers:[{key,name,online,active,today,streak}], prefs:{notifyStarts}}
打完一句                   POST /api/plugins/english/api/typing {completionID,id,seconds,missed?}
  插件回包头               X-Heya-Signal: active=1; day=20261111; today=13; streak=5
回到开始 / 一组做完         插件回包头 X-Heya-Signal: active=0; day=…; today=…; streak=…
首次进页面                 named=false → 先让填昵称；填好之前 hidden=true（采纳 B）
改资料                     POST /api/circle/profile {name?, hidden?}
改提醒                     POST /api/circle/prefs {notifyStarts}
朋友建课（第二期）          POST /api/plugins/english/api/packs/build {requestID, kind:"text"|"scene", value}
```

## heya-relay（Go）
```go
// cloud/circle.go
// Profile 存在 ops 日志里（op "profile.set"），两个节点互相同步。
type Profile struct {
    Account AccountID
    Name    string // 1..20 个字符，不能有控制字符；Named=false 表示还没填过
    Named   bool
    Hidden  bool   // 账号新建时默认 true，直到 Named 为 true
}

// Activity 只存在内存里，也不写 lastseen 文件。节点重启后清空，客户端最晚 3 分钟内会重新上报。
// 不变量：类型里只有整数和布尔值。
type Activity struct {
    Account AccountID
    App     string // [a-z0-9-]{1,32}
    Active  bool
    Day     int32  // 发布者本地日期 YYYYMMDD；拿 today 时，日期不是今天就当 0 处理
    Today   int32  // 0..100000，是绝对值，不是增量
    Streak  int32  // 0..100000
    Seq     int64  // 发布方 heya 自己持久化的递增号（采纳 B），比现有小或相等就丢掉
    At      int64  // 服务端收到的时间（毫秒）
}

type Circle struct {
    Store *Store
    here  map[AccountID]map[string]int64 // 在线：English 页拉列表带 here=1 时记的时间（毫秒），90 秒内算在线；随活动一起转发对端； 起各节点落盘 circle-here.json（见 PeerView.Seen）
    away  map[AccountID]map[string]int64 // 离开：here=2 时记的时间（毫秒）；不比 here 旧且 90 秒内算离开；和 here 一起落盘、转发对端、隐身时清理
    input map[AccountID]map[string]int64 // 最后一次键鼠操作：收到时间减 idle（没带 idle 就是收到时间），即 Seen；同样落盘、转发、清理（）
    Peer  *Peer
    act   map[AccountID]map[string]Activity
}

// 签名接口（都包在 api.signed 里；回包一律带 Cache-Control: no-store）
// POST /v1/circle/activity  {app, active, day, today, streak, seq}       → 204
// GET  /v1/circle?app=&here=1|2 → CircleView；here=1 记在场、here=2 记离开，可带 idle=秒数（0..86400）记 input；没有 awayClear，一律按时间先后（都过滤掉隐身的和已停用的；自己放在 me 里）
// POST /v1/circle/profile   {name?, hidden?}  → 写 op；hidden=true 时同时删掉本节点内存里这人的 Activity，并把删除转发给对端（采纳 B）
// 节点之间：POST /v1/peer/circle（沿用 peer 的鉴权）→ 合并 Activity（按 Seq），或者处理删除
func (c *Circle) report(by Device, w http.ResponseWriter, r *http.Request)
func (c *Circle) view(by Device, w http.ResponseWriter, r *http.Request)
func (c *Circle) profile(by Device, w http.ResponseWriter, r *http.Request)
func (c *Circle) servePeer(w http.ResponseWriter, r *http.Request)

type PeerView struct {
    Key    string `json:"key"` // hmac(节点间共享密钥, account) 取前 12 位，两个节点算出来一样，不暴露 AccountID
    Name   string `json:"name"`
    Online bool   `json:"online"`
    Active bool   `json:"active"` // 3 分钟内没收到 active=1，就当 false
    Today  int32  `json:"today"`
    Streak int32  `json:"streak"`
    Seen   int64  `json:"seen,omitempty"` //；已知限制：intl 不从 cn 拉，只连 cn 的人在 intl 上看可能偏旧（跨境转发超时时），以前只影响 90 秒在线，现在会显示成「N 天前」：English 页最后一次有键鼠操作（input，没有时退回 here；unix 毫秒）；各节点落盘 circle-here.json（here、away、input 同一份），每分钟最多写一次、关机写一次，隐身时删掉
    Away   bool   `json:"away,omitempty"`  //；away 不比 here 旧且在 90 秒内为真（此时 online 为假）。离开的人圆点灰黄、右边「离开 · N 分钟前在线」（N 用 Seen，复用「多久前在线」文案）；「N 人在线」不算离开的人，排序在线、离开、离线
}
```
部署：两个节点的 nginx 白名单都加上 `circle`，用 root 重新载入。先上云端，再发客户端。
 起转发里多了 away、input 两个字段，旧节点严格解码会拒收：只有 cn 往 intl 转发（intl 不推，cn 用宽松解码拉 intl 的快照），所以先换 intl、再换 cn。here=2 不带 idle 时不动 input；Mac 空闲超过一天按 86400 报。

## heya 核心（只加通用能力，不写英语）
```ts
// src/channels/app/signal.ts
export const SIGNAL_KEYS = ['active', 'day', 'today', 'streak'] as const;
export type Signal = { active: 0 | 1; day: number; today: number; streak: number };
export function parseSignal(header: string | undefined): Signal | null; // 键不在白名单、有重复键，或者值不是范围内的整数，整条都丢掉
// plugins.ts 的 pluginProxy：收到回包后先 parseSignal，解析成功再 circle.report(plugin.name, signal)；这个头不回给客户端

// src/cloud/circle.ts
export class CircleClient {
  report(app: string, s: Signal): void;     // active 从 0 变 1 时马上发，其余情况合并后最多 20 秒发一次；seq 记在 $HEYA_HOME/circle.json
  view(app: string, here: boolean): Promise<CircleView>; // here=true 只来自 Heya 页面的 /api/circle，不走缓存；后台提醒用 here=false，缓存 30 秒；没有云身份时回 {me:null, peers:[]}
  setProfile(p: { name?: string; hidden?: boolean }): Promise<void>;
}

// src/channels/app/circle-watch.ts：收件人这边提醒
// 每 60 秒对 config.app.plugins 里的每个 app 调一次 view。第一轮只记个基线，不提醒。
// 某个 key 的 active 从 0 变 1，且 notified[app/key] 不是今天 → 先把 notified 落盘，再调 notify（最多发一次，漏发可以接受）
export function startCircleWatch(d: { circle: CircleClient; notify: (title: string, body: string) => Promise<void>;
  prefs: () => { notifyStarts: boolean }; appTitle: (app: string) => string }): () => void;
// 提醒文案「{name} 开始{appTitle}了」。appTitle 来自插件清单里的 title，核心代码里不写英语。
// notify 的去处：配了 app.notify 就发 NotifyHub（老板的 Bark）；没配就推给已连接的 Heya Mac，用 app 事件流的 notice，由 Mac 弹系统通知。

// app 路由：GET /api/circle?app=、POST /api/circle/profile、POST /api/circle/prefs（登记在 app/index.ts，不放 TASK_ROUTES）

// ——第二期——
// src/plugins/runtime.ts：用引擎自己的 Node 起子进程跑随包插件，崩了就退避重启；每个插件一个随机令牌（环境变量传）
// src/agent/once.ts：aiOnce({prompt, timeoutMs}) → string
//   按 agent.kind 和 agent.api 无头跑一轮，不带工具，也不存会话；不能拿登录探针来用（采纳 B）
//   loopback 地址 POST /internal/ai/once，只认插件令牌；同一时间只跑 1 个，每个插件每小时最多 60 次
//   出错只回固定错误码，不带 prompt、模型原文和凭据
```

## sample-language-plugin
- **第一期，改 Python。**
  - `/api/typing`、`/api/session` 这几个接口的回包都加上 `X-Heya-Signal`。
  - today 和 streak 沿用 `heya_api.stats`，口径不变。注意 typed 数的是完成的句次，不是不同的句子。
  - `/api/typing` 接受 `completionID`，最近 500 个存进 progress.json。同一个 ID 再来，就回原来的结果，不重复计数（采纳 B）。
  - active 的规则：开始一组或者打完一句就是 1；回到开始、一组做完，或者清空进度，就是 0。
- **第二期，加 `node/` 目录。**
  - 接口和 JSON 形状跟 Python 版一样。
  - 用 `build.ts` 建课，分两步：
    1. 先拆句、配中文，写进 `packs/<id>.draft.json`。
    2. 每 4 句补一批拆步、积木和记法，补完一批就写回一次。
  - 全部通过校验以后，改名成 `packs/<id>.json`。有缺的就一直留在草稿里，界面上能点重试（采纳 B）。
  - 启动时扫一遍 `*.draft.json`，没做完的接着做。
  - 带一套入门课 `starter/`：第一次启动时如果一门课都没有，就复制一份进去。
  - 朋友机器上的数据放在 `~/Library/Application Support/Heya/plugins/english`。

## Heya 两端（English 功能模块里）
- **同伴栏**：放在入口页最下方（：人多了不把今天三句和自由练往下挤）。第一行写「N 人在线」，后面跟着在线的人名。下面一人一行：名字、在线点、「正在练」、今天几句、连续几天；离线的人右边写多久前在线（「刚刚 / N 分钟 / N 小时 / N 天前在线」），云端没记到时间才写「离线」。在线的排在前面，同一组里按名字排，不按练得多少排； 起分三组：在线、离开、离线。离开的人圆点灰黄，右边写「离开 · N 分钟前在线」（N 用 seen，复用「多久前在线」文案），「N 人在线」不算离开的人。页面在前台时每 30 秒刷新一次，刷新失败就清空，不显示旧数字。
- **设置**：我的昵称、不让别人看到我、别人开始练时提醒我。
- **第一次进页面**：先让填昵称，同时说明「邀请码用户能看到你的练习数字和状态」。
- **建课页**（第二期）：一个大输入框贴英文，或者一行写场景，下面显示进度条。做完会出现在课程包列表里。
- 页面每发一次 `/api/typing`，都带上新生成的 completionID。要是这次的结果没拿到、需要重试，就用回同一个 ID。

## 否掉了什么
B 的这几处没采纳：
- 固定权威节点，加两节点同步屏障，加 8 条路由。对五到十个人来说太重了。代价是隐身时对端节点可能会有几秒延迟，两台 Mac 登同一个账号的朋友可能会收到两次提醒。
- 本机改用 SQLite。没核实能不能编进字节码，现有的 JSON 文件已经够用。
- 发布主机 generation 接管。

## 实现时要测到（验收用）
- 抓包看上报内容：只有白名单里的整数和昵称，不能出现课程标题、句子或者哈希。
- 隐身打开后，另一个账号再读同伴列表，看不到这个人。
- 重启 heya 后不会补发一串提醒；关掉提醒以后不再发。
- 同一个 completionID 重发两次，数只加一次。
- 跨过午夜以后，today 显示 0。
- 建课做到一半杀掉进程，重启后能接着做完。
- 全新的 Mac 上没有 Python 也能装好，打开就能练入门课。
