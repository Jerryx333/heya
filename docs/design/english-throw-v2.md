# 一起练：扔东西改版

在 `english-throw.md`（第一版，）之上改。老板在全屏小样上逐条确认过，小样就是画面和手感的标准：
`docs/design/english-throw-v2-demo.html`（浏览器直接打开；整页是对方的 Heya，右下浮窗是自己这边）。
画法、轨迹、物理、时长、音效的参数都在这个文件的 `<script>` 里，照着搬到原生，不要另起一套。

## 要做成什么

1. **道具分两组**：扔的 `egg` `leaf` `tomato`；送的 `flower` `coffee`（新加）。送的不震窗口、不留污渍。
2. **一次扔几个**：点一下 1 个；按住「扔」0.9 秒（0.3 秒后进度线开始走）松手 min(道具数,3) 个；有道具即可点「扔一筐」/「送一筐」，发送 min(道具数,10) 个。不限制三秒间隔，发送中的防重复保留。
3. **飞行和砸中**按小样：弧线、旋转、拖影；砸中时窗口震一下（送的不震）；鸡蛋/番茄是不规则溅开加往下流的汁液，蛋黄慢慢下滑；菜叶贴住再滑落；花散花瓣；咖啡杯慢慢落下冒热气；碎渣带重力，在窗口底部堆起来，几秒后淡出。大小按窗口短边缩放（小样里的 `k`）。
4. **扔的人自己看得到**：每次扔，自己的一起练卡下面一张小卡演一遍对方头像被砸；文字分清「正在飞过去 / 被你的…砸中了 / 回到 Heya 时会看到你扔的…」。小卡是本机演的，不是对方屏幕。
5. **等人回来再砸**：收到时 Heya 不是当前 App、窗口不是 key、或最近 120 秒没有键鼠输入，就先存着不播；回来那一刻一起砸，超过一件时顶上一句汇总（沿用现在 summary 的写法，送的写「送了你」）。
6. **留痕迹**：砸完窗口右上角留一个带数字的圆标（最后那件道具的图标），点了打开 English 的记录、清零。不点一直在。
7. **看到了才回执**：对方真的播了，扔的人这边才显示「砸中了，X 看到了」；之前显示「已经扔过去，等他回来」。
8. **记录**：一起练卡里「谁扔过我、送过我」，最近 20 条，谁、什么、几个、什么时候。
9. **今天收到**：送的东西摆出来。自己的在一起练卡里；别人的挂在他名字旁边（最多 8 个小图标）。
10. **不发手机推送**。没开 Heya 照旧云端存一天、下次打开补播。

不做：排行、比赛、新的权限。隐身、关接收、弹药上限 10、只在本机算弹药，都照旧。

## 接口（三处同一份，老版本不能坏）

道具表三处各一张，都加 `coffee`：云端 `ThrowItems`、heya `THROW_ITEMS`、Mac `ThrowItems`（iPhone 这一期不动）。
老 heya 的 `inbox()` 会丢掉不认识的道具，老 Heya 的 `validItem` 也会丢：老版本收不到咖啡，不报错，接受。

### 云端 heya-relay `cloud/circle_throw.go`

```go
type Throw struct {
    ID, From, To, App, Item, At  // 原样
    N    int   `json:"n,omitempty"`    // 1..10 整数；0 当 1（老 heya 不带）
    Seen int64 `json:"seen,omitempty"` // 收件人真的播了的服务端毫秒；0 没播
}
// POST /v1/circle/throw {app,to,item,id,n?}   合同目标为 n=0..10 整数（0 兼容旧版），同 id 幂等、不限制三秒；云端独立仓库实际支持与部署状态未核实，本单仅改 heya/Heya
// POST /v1/circle/seen  {app,ids:[…≤50]} → 204
//      只标自己 inbox 里的、还没标过的；标了不删（留到 24 小时过期，去重照旧）；不认识的 id 忽略
//      circleUpdate 加 Seen *struct{To AccountID; IDs []string; At int64}，forward 给另一节点；
//      merge / snapshot 合并时：同 id 已有而对面带 Seen、本地没有 → 取对面的 Seen
// GET  /v1/circle/inbox?app= → {items:[{id,from:{key,name},item,n,at}], sent:[{id,to:{key,name},item,n,at,seen}]}
//      items 照旧（多一个 n，n 恒 ≥1）；已 Seen 的照样回（heya 按 id 去重）
//      sent = 最近 24 小时我扔给别人的（扫所有 inbox 里 From==我 的），at 升序；对方已隐身/关接收的不回
// GET  /v1/circle?app=  peers[] 和 me 各加 gifts:{flower:2,coffee:1}
//      = 该账号 inbox 里最近 24 小时、Item 是送的（flower/coffee）的 N 之和；没有就不带这个字段
```

隐私不变：上行只多 `n`；`seen` 只告诉发件人「播了」和时间。

### heya

```ts
// src/cloud/circle.ts
export const THROW_ITEMS = ['egg','leaf','tomato','flower','coffee'] as const;
export const GIFT_ITEMS = ['flower','coffee'] as const;
export type Thrown = { id; from:{key,name}; item; n: number; at };            // 云端没带 n → 1
export type Sent   = { id; to:{key,name}; item; n: number; at; seen?: number };
CircleClient.throw(app, to, item, id, n)
CircleClient.inbox(app): Promise<{ items: Thrown[]; sent: Sent[] }>
CircleClient.seen(app, ids)
// CircleView 的 me / peers 透传 gifts

// src/channels/app/circle-throw.ts
Ammo.take(app, n = 1): boolean      // 不够 n 个就一个都不扣
Ammo.refund(app, n)                 // 云端没收下时退回（现在用 earn 退 1 个，改掉）
// 收件：现在「广播前写 seen」只保证不重复广播。改成两级：
//   delivered[id] = 首次广播时间；acked[id] = Heya 报播过的时间。都落盘在 circle-inbox.json，留 25 小时。
//   每次轮询：没 delivered 的照旧广播 circle-throw；
//   有新的 Heya 连上时（hub 客户端数从 0 变多，或新连接）把 delivered 但没 acked 的再广播一次（late=true），
//   Heya 自己按 id 去重。这样 Heya 存着没播就被关掉也不丢。
// 记录：$HEYA_HOME/circle-log.json，最近 50 条 {id, dir:'in'|'out', peer:{key,name}, item, n, at, seen?}
//   in 在首次广播时记；out 在 throw 成功时记；sent 里带回 seen 时补上并广播
// 广播帧：
//   circle-throw {app, items:[{id,from,item,n,at}], late}        // 多一个 n
//   circle-seen  {app, items:[{id,to:{key,name},item,n,seen}]}   // 每个 id 只发一次

// circle-routes.ts
// POST /api/circle/throw {app,to,item,n?}  n 为 1..10 整数，默认 1；扣 n 个；失败退 n 个；回 {ammo}
// POST /api/circle/seen  {app,ids:[…]}     Heya 真的播了才调；heya 记 acked、补记录、转云端（云端失败不报错，下次轮询重试）
// GET  /api/circle?app=  多回 log:[最近 20 条]，me/peers 带 gifts
```

新版 Heya 的 `GET /api/events` 握手带 `X-Heya-Circle-Version: 2`（沿用 X-Heya-Client 的附加请求头方式，旧 heya 忽略），heya 在接纳连接的同步步骤里按已验签设备 ID 为所有已装插件登记 v2 能力，早于首次轮询。`GET /api/circle?app=english&v=2` 仍能按设备 + app 登记；能力保留在本次 daemon 生命周期。每条该设备的 SSE 连接各补发一次 delivered 未 acked 的件，只向新版连接发。没有任何新版连接时，按老办法广播即 acked，并落盘 pending seen、向云上报；后续 ack 不重复上报。`v` 以外的未知 circle 查询参数仍然 400。

云端拒绝 throw 时退回整批弹药；本机不保留发送间隔 gate。相同 sent 轮询不重写 circle-inbox.json。

### Mac Heya（`apps/desktop/internal/features/english/`）

- 原有 `features.Overlay`（整窗画）、`Events`、`Open` 复用；实现核对后补通用 `Context.WindowKey`、`OverlayMotion.OverlayOffset` 和 connected 通知（宿主没有内容偏移/精确 key 查询口子）。未知 SSE 帧统一交功能注册表过滤；HTTP Plugin 白名单补 v=2 和 seen，避免转到插件服务。功能模块不许碰主体（`scripts/feature-boundary.ts`）。「今天收到」所以放一起练卡里，不放主窗口左栏。
- `throw.go` 已经 574 行，业务文件上限 800：先拆（道具画法 `throw_items.go`、砸中和碎渣 `throw_fx.go`、小卡和记录 `throw_card.go`），再加东西。
- 「人在不在」：App 是当前 App、窗口是 key、最近 120 秒有输入。ui 包里没有现成的就加一个最小的只读查询（放 ui 或 appstate 都行，但功能模块只读它，不反向依赖）。
- 窗口震动：只挪 Overlay 画的东西和内容的偏移，不动真窗口位置。系统开了「减弱动态效果」就不震。
- 拖道具到头像上松手甩出去：ui 包支持拖动就做；不支持就不做，在回报里写明，不为它改 ui 包。
- 文字进 `throw_texts.go`，中英文都写。
- 音效：小样里是现场合成的（两三个正弦加噪声）。Mac 上用 `sound.go` 现有的办法；没有合适的就按小样参数生成短 wav 放进资源。
- 设置里现有的「接收扔东西」开关不变。

## 验收（都要能看到）

1. 云端 `go test./cloud/ -run 'Throw|Circle'`：目标行为（云端独立验收，未核实）：连续发送可成功，n=1..10 接受、n=11 拒绝；seen 后发件人的 sent 带 seen；seen 跨节点合并；gifts 数对；老请求（不带 n）照旧 204。
2. heya `node --test test/circle-throw.test.ts test/circle-routes.test.ts test/circle.test.ts`：扣 n 个、不够不扣、失败退 n 个；delivered 没 acked 的在新版 Heya 连上时重发、老版不重发；记录进出各一条；circle-seen 每个 id 一次。类型检查 `node node_modules/typescript/bin/tsc --noEmit -p.` 过，`scripts/line-limit.ts`、`scripts/feature-boundary.ts` 过。
3. Mac `cd apps/desktop && go vet./... && go test./internal/features/english/`：五种道具各一次砸中不 panic；人不在时不播、回来才播、超过一件出汇总；播了才调 seen；圆标数字对、点了清零；按住 0.9 秒出 min(弹药,3) 个；弹药 ≥1 可扔一筐，发送 min(弹药,10) 个。
4. 离线截图（办法见 `apps/desktop/docs/` 里离线截图的说明，无窗口渲染）：鸡蛋、番茄、菜叶、花、咖啡各一张砸中中段；扔一筐一张；人不在时的卡片状态一张；圆标一张；一起练卡（两组道具、弹药、小卡、今天收到、记录）亮暗各一张。放 `apps/desktop/docs/shots/throw-v2/`（不提交也行，回报里给路径）。
5. 老版本兼容：不带 n、不调 seen 的老 heya + 新云端，行为和现在一样（用测试证明）。

（上面 heya 一节里「v=2」那条兼容做法，实现时有更简单、同样不让老 Heya 重播的办法可以换，改完把这一节改成实际做法。）

## 已知限制

- 播完、seen 还没发出去时退出 Heya，下次启动会再播一遍（窗口不到 1 秒，接受）。这指正常送达时的间隙；网络失败时待发窗口可能更长。
- Mac 对 seen 的 4xx 丢弃待发 ID，本次连接不再请求，connected 后重新探测；网络错误和 5xx 按 3 秒起翻倍、60 秒封顶重试，成功或重连清退避。空 Overlay 不因回执持续重画。
- v2 GET 因 400 回退旧查询且成功时记为老 heya：隐藏咖啡和一筐、按住仍一次一个；保存的咖啡选择暂用鸡蛋。系统空闲时长最多每秒查询一次。
