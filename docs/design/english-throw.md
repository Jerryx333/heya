# 一起练：扔东西

先比了两份设计：A 是 Claude 写的，B 是 codex-sol 写的（原稿在任务目录 775/design-{a,b}.md，评分标准 775/criteria.md）。选 A 做底子：

| 标准 | A | B |
|---|---|---|
| 送达不重复不丢 | 4（节点重启丢未播件） | 5（落盘 + 租约） |
| 接口小 | 5（云端 2 个，heya 1 接口 1 事件） | 2（云端 6 个 + 对端命令信箱 + 插件新头） |
| 隐私与开关 | 5 | 5 |
| 延迟与开销 | 5 | 4（cn 不可用时整个停） |
| 弹药一致 | 4 | 5 |
| 不易改坏 | 5 | 2 |

B 的 cn 单点裁决、落盘日志、播放租约，正是 english-circle.md 已经否掉的「固定权威节点」路子；对五到十个人的玩具太重。从 B 补进来：
- **推出去不等于看到了**：Mac 收到时窗口藏着或最小化，先存在内存里，等窗口出来再播（汇总）；不能因为常驻连接还在就当作已播。
- **弹药只在本机**，两台 heya 各算各的（已知限制，与提醒一致）。
- 每人一行只放「上次选的道具」一个按钮，旁边小箭头换道具，选了就记住。
- 点砸中层只打开 English 并选中扔来的人，「扔回去」照样花一发，不限制发送间隔。

没采纳 A 原稿的游标：云端每次回最近 24 小时内最多 50 件，heya 按件 ID 去重（seen 留 25 小时），两节点时钟差、乱序都不影响。

## 调用链
```text
攒   Heya 每打对一屏（单词/短语/整句，跳过不算，同一轮回去重打不重算）POST /api/circle/earn {app} → heya Ammo.earn +1，上限 10，回 {ammo}；Heya 数字变大时练习页顶上淡出「+1 · 还能扔 N 个」1.5 秒（，；原先按信号 today 差值、整句才给，已去掉）。已知取舍：领取失败那屏不补、接着练后回退可能多给一个、并发回包可能短暂显示旧数，下次读同伴纠正
看   GET /api/circle?app=english → {…, prefs:{notifyStarts,onlineToast}, me:{…,throws}, ammo:3}
扔   Heya POST /api/circle/throw {app,to:<peerKey>,item}
     heya：无三秒 gate；Ammo.take 同步扣 1 落盘（0 → 409 no-ammo）
          → 云 POST /v1/circle/throw {app,to,item,id}（id 随机 16 hex，同 id 云端幂等）
          云 4xx → 退回 1，原样回；两节点都 5xx → 退回 1，502；成功 200 {ammo}
云   挡下：自己、对方不存在/停用/隐身/关了接收(Profile.NoThrows)、发件人隐身/没起名 → 4xx
     存 inbox[to]：每人最多 50 件、24 小时；cn 收的 forward 给 intl，intl 收的由 cn 拉 snapshot 合并（按 ID 去重）
收   heya：有 Heya 连着（hub 有客户端）时每 3 秒 GET /v1/circle/inbox?app=english；一个都没有就不问
     云回 {items:[{id,from:{key,name},item,at}]}（at 升序，name 取发件人现名）
     heya：去掉 seen 里的 → 先落盘 seen 再 hub.broadcast circle-throw {app, items, late}
          late = 最早一件距今 >30 秒（不在时攒下的）→ Heya 播一张汇总
Heya 收 circle-throw → 窗口可见：整窗砸中层 3 秒（late 时汇总卡）；不可见：存着等可见再播（汇总）。收到后 2 秒内没画出来就算不可见
     汇总写全这批每个发件人：「你不在时 example-user 扔了你 2 个鸡蛋；el 扔了你 1 朵花」
     点砸中层 → 打开 English，选中扔来的人；点「扔回去」= POST /api/circle/throw
```

## 云端 heya-relay `cloud/circle_throw.go`
```go
var ThrowItems = []string{"egg", "leaf", "tomato", "flower"} // 云端唯一一张道具表
type Throw struct {
    ID   string    `json:"id"`   // [0-9a-f]{16}，发件 heya 生成
    From AccountID `json:"from"`
    To   AccountID `json:"to"`
    App  string    `json:"app"`
    Item string    `json:"item"`
    At   int64     `json:"at"`   // 收下时服务端毫秒
}
// Circle 加 inbox map[AccountID][]Throw、lastThrow map[[2]AccountID]int64，只在内存；节点重启清空（丢未播件，接受）
// Profile 加 NoThrows bool（零值=接收，旧日志兼容），POST /v1/circle/profile 多收 throws?:bool
// POST /v1/circle/throw {app,to,item,id} → 204 | 400 invalid | 404 no-peer | 403 closed | 429 slow；同 id 已有 → 204
func (c *Circle) throw(w http.ResponseWriter, r *http.Request, by Device, body []byte)
// GET /v1/circle/inbox?app= → {items:[…]}；顺手清过期；收件人已隐身/关接收时回空
func (c *Circle) inbox(w http.ResponseWriter, r *http.Request, by Device, _ []byte)
// circleUpdate 加 Throw *Throw；merge 去重、过滤；snapshot 带上 inbox；隐身/关接收时 clear 清掉 inbox[to]
```

## heya
```ts
// src/cloud/circle.ts
export const THROW_ITEMS = ['egg', 'leaf', 'tomato', 'flower'] as const; // heya 唯一一张表
export type Thrown = { id: string; from: { key: string; name: string }; item: ThrowItem; at: number };
CircleClient.throw(app, to, item, id): Promise<void>; CircleClient.inbox(app): Promise<Thrown[]>;
// src/channels/app/circle-throw.ts  $HEYA_HOME/circle-ammo.json {app:{count}}（ 起每打对一屏 POST /api/circle/earn 加一，不再按信号 today 差值）
class Ammo { earn(app); take(app, n = 1): boolean; refund(app, n); count(app): number } // 无发送间隔 gate，失败退回整批
// src/channels/app/circle-inbox.ts  $HEYA_HOME/circle-inbox.json {seen:{id:at}}
startCircleInbox({circle, apps, clients, broadcast, home, now}): () => void
// circle-routes.ts：POST /api/circle/throw、POST /api/circle/earn {app}；GET 加 ammo；profile 多收 throws
```

## Heya
- Mac：`internal/features/english/throw.go` 道具表（名字、颜色、音效）、卡上按钮、Model.Throw；主包 `ui_circle_throw.go` 整窗砸中层（appstate Deps.CircleThrow），窗口不可见时攒着。
- iPhone：`Features/English/EnglishThrow.swift` 同上；ChatModel 收 circle-throw 交给它；App 在后台时攒着回前台播。
- 老 Heya 不认 circle-throw，会被当作已播（heya 不知道谁认）：已知限制，换版即好。

## 部署
nginx 按 `/v1/circle/` 前缀放行（deploy/*.conf 已核实），不用改。先云端两节点，再 heya，再 Heya。老 heya 不调新接口；GET /api/circle 没 ammo 字段时 Heya 不显示道具按钮。

## 验收
- 两个账号各一台：打一句 +1，扔了对方 5 秒内整窗砸中，跨两节点都测。
- 弹药 0 扔不了；同一人连续两次投掷可成功（本机不限制间隔）；隐身/关接收的人扔不到，且已在收件箱的也不再送。
- heya 重启、云端重复回同一件，Heya 只播一次；Heya 全关着时 heya 不问云端；重开 Heya 播一张汇总。
- 抓包：上行只多道具名、收件人 key、件 ID。
