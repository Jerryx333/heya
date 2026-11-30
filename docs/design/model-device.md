# 新建任务的模型和运行设备

用户要的：「选的是模型，不是哪台的哪个账号」。选了模型，只列能跑它的电脑；选了电脑，只列那台能跑的模型。两边用同一份结论。「自动」只在能跑这个模型的电脑里挑最闲的。指定了某台，就只在那台用这个模型跑，跑不了直接报错，不换电脑也不换模型。只有某台独有的（本地模型、只在那台登录的账号）才只能在那台跑。按量付费不能悄悄用上。

为什么重做：、、、 一路补了四次，问题都出在同一个根上。菜单里每一项是「这台的某个账号 + 某个模型」（`Pick`，名字像 `claude-code/claude-93cd71a3:claude-opus-5-5@medium`）。账号编号每台各自生成，同一个 Opus 5.5 在家里那台叫 `main`，所以跨机对不上，只能靠 `boundHere`、`ownModelThere`、`sameAccountLeads`、`mainLead`、`exact` 这些特例来猜。

设计比过一轮：我（Claude）和 codex-sol 各出一份，deepseek-lead 匿名评，28 比 27 选了我这份做底子，理由是改动面小、特例真删掉。从 codex-sol 那份补进三处：身份里带上明确的强度（`null` 也有含义）；严格交接用新的事件种类，旧版对端不认识就拒收，不会落回旧逻辑；按量付费的同意绑定到这一单。否掉了它的「先准备、再提交」两步交接、四张新表和 clientId 幂等：现有交接已经有 epoch 和 reservation 去重，规模不值。额度用完半路回落照旧。评委另提的风险也处理了：能力清单只在变了时才传（不随 15 秒的状态帧整份重发）；中转账号不能冒充官方模型；隐私和锁单按执行那台解析出的账号判定。

## 用起来是什么样

```ts
// 新建任务页（Mac、iPhone 同一个接口）。菜单和置灰只读这张表，不再看 hereOnly。
// GET /api/task-options
{
  models: [{ choice: 'anthropic/claude-opus-5-5', label: 'Opus 5.5', maker: 'anthropic', efforts: ['low','medium','high','xhigh','max'], local: null },
           { choice: 'local/qwen36-heretic-pal', label: 'Qwen3.6 Heretic', maker: 'qwen', efforts: [null], local: 'example-userdeMacBook-Pro' }],
  computers: [{ id: 'local', name: 'ExampleMacBook-Pro', self: true }, { id: 'd_1', name: 'example-userdeMacBook-Pro', self: false }],
  // 一格 = 某模型某强度 × 某台。两个方向的置灰都查这里。
  cells: [{ choice: 'anthropic/claude-opus-5-5', effort: 'medium', computer: 'd_1', state: 'ready', billing: 'subscription' },
          { choice: 'local/qwen36-heretic-pal', effort: null, computer: 'local', state: 'blocked', why: 'model-missing' }],
}

// 发送：只说模型、强度和电脑。
// POST /api/tasks { prompt, selection: { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }, computer: 'd_1' }
//   → 400 { error: 'computer-offline' | 'model-missing' | 'effort-unsupported' | 'metered-consent' |... }（和表里 why 同一套码）
//   → 200 { id, computer: 'd_1' }
// 那一格是 metered-consent 时，App 先弹「这台只能按量付费，确定吗」，确认后带 meteredOk: true 重发。

// 家里那台收到交接（新事件 start-exact）：
const r = resolveSelection(myBindings, ev.selection, { meteredOk: ev.meteredOk === true });
if ('refuse' in r) refuse(ev, r.refuse);          // 不退到同账号别的模型，也不退到主会话座位
else createTask({ seat: pickKey(r.binding.pick), selection: ev.selection,... });
```

## 类型

正本在 `src/models/types.ts`（只有类型）。要点：

- `ModelRef = { ns, id }`：跨机通用的模型身份。`ns` 是厂家命名空间（`anthropic`、`openai`、`deepseek`），本地模型一律 `local`。不含账号、电脑、工具和端口。`opus`、`@default` 这类会漂的别名必须先展开成具体型号；展不开的（一个账号的 `@default` 对应多个型号、中转账号的别名）不进新建任务的菜单，那个账号的具体型号照常列出。
- `Selection = { model: ModelRef, effort: Effort | null }`：任务的合同。`effort: null` 表示不传强度：模型没有强度档，或明确声明 `allowDefaultEffort` 的模型使用工具默认档；接收端须有同一 null 绑定，不能静默换成明确档位。
- `Binding`：某台把一个 `Selection` 落到自己哪个 `Pick`，只在那台内部用，不出本机。
- `Offer`：某台对外报的「我能跑什么」，只有身份、强度、计费类别、是否本地，不带账号。
- `Cell`：一格的结论，`ready` / `metered-consent` / `blocked + why`。

## 模块

| 模块 | 管什么 |
|---|---|
| `src/models/types.ts` | 上面的类型 |
| `src/models/identity.ts` | 目录里的模型 → `ModelRef`；别名展开；中转账号只能报它自己声明的 `ns`，不默认继承 `anthropic` |
| `src/models/bindings.ts` | `localBindings(catalog, ctx)`：本机每个 `Selection` 挑一个账号，顺序 订阅/免费 → 积分 → 按量；暂停、停用、工具没就绪的不算。`resolveSelection()` 只做精确落座或拒绝 |
| `src/models/cells.ts` | `taskOptions(self, peers, draft, now)`：唯一的判定。草稿里的目录、附件、锁定、隐私也在这里算，App 菜单、`POST /api/tasks` 校验、「自动」挑电脑都用它 |
| `src/computers/placement.ts` | `placeTask` 多一个参数：只在 `cells` 里 `ready` 的电脑中挑；`pinRefusal` 删掉，改读那一格的 why |
| `src/computers/handoff.ts` | 发新事件 `start-exact`（带 `selection`、`meteredOk`）；收到时只调 `resolveSelection`。旧 `start` 路径只留给旧版对端发来的单，不再新发 |
| `src/channels/app/task-options-routes.ts` | `GET /api/task-options` |
| Mac `ui_task_picker.go`、`ui_task_computer.go`，iPhone `NewTaskPanels.swift` | 只按 `cells` 置灰、显示 why 的中文 |

删掉（新路径不再用）：`boundHere`、`ownModelThere`、`hereOnly` 的判定逻辑（`GET /api/seats` 的 `hereOnly` 字段暂留给旧 App，值由 `cells` 算）、新建任务里的 `machine-account`、`sameAccountLeads`、`mainLead`、`exact`、`pinRefusal`。

派单座位（aiw）不在本次范围，仍由执行那台自己挑。

开单时本机只认这一单落到的座位：在本机跑，带队和准入看落座的那个座位；交给另一台跑，本机哪个座位都不带队，「AI」页登记的主会话不拿来做准入（2026-11-20：主会话 Codex 暂停后，「自动」派给另一台的 Opus 单全被 `seat-disabled` 拒掉）。开单被拒时 App 照表里 why 的同一套说法讲原因，不认识的码也连码带出。

交给另一台跑的单，本机记录的 kind 跟着模型走：先看那台的清单里这个模型用哪个运行时（`Offer.kind`），旧版对端不报就用本机同一模型的运行时（同），都不知道才留占位；不再记成本机主会话的 kind。

## 存储和报文

- `agent_tasks` 加一列 `selection TEXT`（JSON `Selection`）。`seat` 照旧存本机落座的结果。老任务这一列为空，行为不变。
- 电脑状态 `ComputerStatus` 加 `offerRev: string` 和 `features: string[]`（含 `'exact-model-v1'`）。整份 `Offer[]` 不随 15 秒状态帧走：对端发现 `offerRev` 变了，才经 `/api/computer/offers` 取一次缓存。清单只给发起那台做菜单和挑电脑用；能不能真跑，以接收那台 `resolveSelection` 为准。
- 没有 `exact-model-v1` 的对端，整列置灰「那台 Heya 版本旧，先升级」，「自动」不派过去，`start-exact` 也不发过去。

## 和设置页同一份来源

在  发现选择器和「设置 → AI → Agent」对不上：派活工具在设置里开着、选择器里不见；家里那台把 Codex 模型名写成小写 `gpt-6-astra`，和设置页的 `GPT-6-Astra` 两套名字。定了做数据打通，界面样子归。

- 清单：`liveModels` 除了能跑的 `offers`，另给本机一份 `shelf`（`bindings.ts` 的 `localShelf`）：设置里有、新建任务在本机跑不了的模型。只接派出去的活的工具（aiw）一律 `cannot-lead` 并记工具名，暂停的（工具、账号、模型、单个强度、座位开关）`paused`；停用的凭据、借隧道的模型、没登录的 Claude Code / Codex（按本机 `status.agents` 的 `ready`）照旧不列，暂停了也不列；派活工具没有登录这一说，照列。`taskOptions` 把 `shelf` 并进模型表，本机那一格写它的原因；`shelf` 不进 `/api/computer/offers`，别的电脑不知道它。
- 不重复：同一模型按 `choiceKey`（id 小写）认；派活工具的 id 去掉前面的供应商（`deepseek/deepseek-flash` → `deepseek-flash`），没写厂家的按同 id 或同名并到已有那一行。已有能主导路子的模型，派活工具不给它加行也不加档；暂停的档照旧加，写「暂停了」。
- 名字：`modelLabel` 一个函数，设置页（`/app/agents`、座位标签）、选择器、另一台报来的名字都过它；规则和 Mac 的 `modelName` 一样，配置写了正经名字就照用。小浣熊按实时倍率改的名字（`displayCatalog`）两边也共用。
- 接不成能主导账号的派活模型逐个查过（ 证据页的表）：WorkBuddy、Qwen Code、千问、Qoder、豆包没有能直接调用的接口；pi 的 sample-provider/gpt-6-sol 能接成 Codex 的按量账号，OpenCode 的 Zen 免费模型要先在免费来源桥里加一层格式转换，这两条等确定。

## 额度用完时

「不换模型」管的是开单和交接：落不了座就拒，不拿别的顶。任务跑到一半 Claude 掉登录或额度用完：这一轮还没动手的，仍走回落（`src/agent/ingest.ts` 的 fallback，）：临时换到主 Agent 的免费私密备用重做、出红条、恢复后换回，只在执行那台内部换，不换电脑，任务里写明换过；动过手的不再回落，停下来问老板（2026-11-22  第⑥步，老板经 「按你的建议做」，推翻、/「总之要保证能顺利干活」在任务出故障上的适用，见 agent.md「任务出问题时停下来问」）。

## 按量付费

- 计费类别从账号正本读（`AccountDef.cost`），不从 `Seat.cost` 读：后者把订阅、积分、按量都写成 `paid`。
- 某格只剩按量时是 `metered-consent`：「自动」不选它；老板指定那台时 App 弹确认，确认后这一单带 `meteredOk: true`。只管这一单，不管它的子单和它派出去的活。接收那台照样核对自己的规则，规则不许就拒。
- 不做长期许可，老板以后要再加设置项。

## 兼容和部署

| 组合 | 怎么办 |
|---|---|
| 旧 App → 新后台 | `POST /api/tasks` 带 `seat`/`computer` 的老写法照收：由 `seat` 推出 `selection` 再走新路径；推不出就走旧路径 |
| 新后台 → 旧对端 | 那台整列置灰，不发 `start-exact` |
| 旧对端 → 新后台 | 旧 `start` 照旧收，只是找不到座位就拒收，不再退到别的模型 |
| 已在跑的任务、定时、子任务 | 没有 `selection` 的照旧，不补写 |

顺序：两台后台先升（加列、报 `offerRev`、能收 `start-exact`），核对两台报的清单和实际落座一致；再换 Mac Heya、装手机。

## 同时写、崩溃

- 每台只写自己的清单，只读别人的缓存，没有共享写。
- 只有别的电脑在读数缺失、不全或超过 45 秒时判 `computer-offline`。回答请求的 daemon 所在本机不会因负载未知或过期离线；本机仍检查名额、已知内存压力、Agent 就绪、密钥、模型/强度、厂家锁和计费同意。「自动」没有可打分的 ready 电脑时，落到本机的 ready 格子；点名本机也能开。别台确实 ready 且能打分时仍按原规则选择，不伪造本机分数。
- 交接沿用现有 epoch、reservation 去重：同一单重发不会开两单；接收那台拒收时，发起那台的任务停下写原因，不改在本机跑。
- 清单缓存是旧的（对端刚改了账号）：最坏是菜单说能、接收那台拒收，老板看到原因，不会换模型。

## 验收

1. 两台账号编号完全不同、都有 Opus 5.5：菜单里只有一个 Opus 5.5，两台都能选；指定家里那台，那台落在它自己的订阅上。
2. 本地 Qwen 只在家里那台：选它只有家里那台可选；「自动」也只派到家里那台，本机读数缺了也不落回本机。
3. 另一台离线、没登录、没这个模型、没这个强度：各自写原因，不换模型、不换电脑。
4. 那台只有按量：没确认时不跑；确认只管这一单。
5. 已在跑的任务、定时、子任务和旧 App 照旧。
