# 功能模块与 English

## Heya Mac Apps（功能模块，，「我们 mac app 也要支持」）

和 iPhone 同一套功能模块（`docs/design/app.md`「功能模块」）：功能标 `Top` 的放在左栏 New task、要事下面（English），其余在 Review 之后一组 Apps；标 `RightPane` 的点了在窗口右边开一栏 420pt（`ui_side.go`），左边选的任务或页面不动，再点收起，开着哪个存 `~/.config/heya/side-pane`，窗口宽减左栏减 420 不到 580 时，右栏出来那一刻窗口往右加宽到够（碰屏幕右边往左挪，全屏/缩放中等退出全屏再加；`ui_side_window.go`），关右栏时窗口没被动过就还原，屏幕仍放不下才浮在中间页上带阴影；File 菜单 English（⌘E）开关右栏；上下键走左栏跳过右栏的行。右栏也可以弹成独立窗口：标题行「关闭」左边按钮把 English 移到 440×820、隐藏标题栏、StateKey 记住位置大小的窗口（标题 English，最小宽 380），顶部条「放回右侧」回右栏；窗口开着时左栏行和 ⌘E 只把窗口提到最前，红点/⌘W 关掉 English，Esc 留给页面；`side-pane` 文件写 `window:english` 区分，旧文件只有功能名当右栏；窗口有焦点时 `Context.WindowKey` 为真；同一个 page 只在一处画，Shown/Hidden 配对。其余的：列编进 App 的功能（`ui_apps.go` 的 `featureList`）和 `GET /api/plugins` 的交集；失败一分钟后再问（太旧的后台在连接时就被接口大版本挡下）。上下键走左栏时排在最后。

- 边界：功能在 `internal/features/<name>/`，只能用 `internal/features`（`Context` 的 Get / Post / Run / Update、`Colors`、`Describe`）、mygo 和标准库；不许别的第三方库；整个 Mac App 里只有 `ui_apps.go` 引用功能包。`internal/features/boundary_test.go` 按允许列表守这两条（测试文件除外）。
- Mac 安装包可省略英语插件。后台没有注册该功能时，客户端按插件清单隐藏入口。
- 请求：`appstate.State.Plugin` → `heyaapi.Client.Plugin`，签名后发 `GET|POST /api/plugins/<name><path>`，回包原样交给功能。
- 页面第一次打开时建好，App 运行期间保留，离开再回来接着做；离开时 `Hidden`（English 停朗读）：换到别的页、窗口隐藏、最小化、关闭（含退出）、回到配对页都算。没东西可打的页（失败、空、版本旧、全跳过）重开时重新读，全跳过的忘掉这次跳过的。
- English（`internal/features/english/`， 改版，设计见 `docs/design/app.md`「English 改版」）：在右栏里，规则、流程、接口和 iPhone 一样（课程→课目录、默认 current、四档难度、5/10/20/整课/自定义组大小、按 position 续练和 done/restart；详见「English 课程目录」），没有屏幕键盘，底部工具栏 朗读/显示答案（隐藏答案）/下一题。按键：页面根元素 `Focusable` + `InputMethod(false)` + `HandleInput`，只认按键：字母、数字、标点由 `keys.go` 换成字（输入法不组字），空格和回车判词、退格退一格；⌘' 朗读、⌘; 显示/隐藏答案、⌘→ 下一题、⌘← 上一题；Esc 用根元素的 `Shortcut` 接（窗口自己也有 Esc，最内层先拿到）；先点一下右栏才收键，点按钮、点格子后焦点回到页面。朗读：经 heya 取 Ava 音频写进临时文件，`/usr/bin/afplay` 播，换屏、离页就停；按键音和打错音照 iPhone 可选：开源版只随包附授权已核实的 8 个 Mechvibes Cherry MX 录音包（蓝、黑、棕、红轴，各 ABS / PBT）；按键片段转为 Ogg Vorbis（`oggenc -q 8`），和索引一起内嵌在 `sounds/keys/`。设置只列有文件的录音包；旧设置选了缺文件的包时回到合成音「轻点」（tick）。咔嗒、打字机、气泡、轻点、Duang、蜂鸣均为本地合成；实体键盘按哪个字母放哪个字母的音，退格、回车、空格放包里专门的音；页面一出现就把选中的包读进内存，设置里选中马上试听。「这句怎么记」卡（只在 Mac）：句子带 `memory`（sample-language-plugin 用本机 Claude 提前拆块、写记法，`memory.json`，校验后挂到 /api/practice）时，记法卡在同一句的单词、短语、整句各屏及答对态均显示于格下固定可滚区域：中文分块常亮，英文块和对应记法只随实际打过的块亮出，当前块圈出，不受显示答案开关控制；未打过的块保持虚线短横和原占位文案。英文与短横叠放取最大宽高，记法按真文字隐形占位，计数单行定高，同一句卡框位置和大小不变。设置「显示「这句怎么记」」（showMemory）默认开启，旧设置缺字段也开启；关闭仅留空区域，不移动题目与格子。；数据不合格（拼不回原句或中文）不显示卡。开源版随包附带 Kenney Interface Sounds（CC0）制作的六级升调连击音和整句完成音，格式为 Ogg Vorbis。对应文件缺失时静音。彩纸用元素的 `Draw` + `AnimationFrame` 画在格子区，轻晃、连击跳动用 `Keyframes`。一起练未起名时，入口页统计行下、自由练上方有起名提示卡：预填 macOS 用户全名（空时短名，裁成 1–20 字、去控制字符），「就叫这个」按 name、hidden=false 保存；起好名后不再出现，底部一起练卡只留标题和列表，设置页起名照旧。设置存 `~/.config/heya/english.json`。字体用 Heya Mac 全局的系统字体（Heya Mac 其余界面都不用 Geist，跟着 Heya 的主题统一）；中文整句用 mygo 的 `Balance()` 均衡换行，长了缩到 14.5，最多 6 行。离开右栏、换屏、✕ 时，等着读的任务不再读（`live` 轮次）；其余规则（绿着点下一题、重打不重复记、接着练重读进度、只算这次打的）同 iPhone。
- Mac English：打字时只保留中文题目和格子，默认隐藏答案；显示答案/第三次判错打开题目上方的绝对定位浮卡（英文及可用音标），可再次隐藏。格宽只按答案词加左右留白，输入居中裁切，第三次错的逐字对照也不撑宽。格下音标一直预留空间，答对才显示，受 ShowIPA 控制；去掉释义行及其占位，并移除「单词下显示中文」开关，ShowMeaning 仅为兼容旧设置文件保留。整句英文与单词/短语同为 26×gameScale，换行且每行居中，取代 Mac 的旧整句小字靠左版式；单词/短语沿原 settle 计时；整句答对后，有有效记法卡且 ShowMemory 开启时停留，卡下显示可点击的「空格 / 回车 下一句」（英文 Space / Return: next sentence），空格、回车、点击提示或下一题继续；无有效卡或关闭显示时沿普通步骤的朗读和 settle 计时自动前进，最后一句同样进入完成页。记法卡在同一句的单词、短语、整句各屏及答对态均显示于格下固定可滚区域：中文分块常亮，英文块和对应记法只随实际打过的块亮出，当前块圈出，不受显示答案开关控制；未打过的块保持虚线短横和原占位文案。英文与短横叠放取最大宽高，记法按真文字隐形占位，计数单行定高，同一句卡框位置和大小不变。设置「显示「这句怎么记」」（showMemory）默认开启，旧设置缺字段也开启；关闭仅留空区域，不移动题目与格子。旧 hint 字段忽略，不再提供档位设置；iPhone 不变。
- English 撇号：词内撇号（两侧都是字母或数字）占一格，`' ’ ‘ ‛ ′ ＇ ʼ` 统一成直撇号；词首尾撇号和其它标点仍忽略。输入完全不含撇号时允许省略，含撇号则须完全匹配；打满长度也按是否含撇号计算。整屏判对后补上漏打的撇号，判前不补；第三次判错后的逐字对照按同一省略规则对齐。物理撇号键与弯撇号字符可输入；⌘' 朗读不变，双引号仍不算。错词统计用原题的 `WordKeys` 保留旧键，进度不迁移；同包代码也用于 wasm 演示。

Mechvibes 的 MIT 全文放在 `apps/desktop/resources/Mechvibes-LICENSE.txt`。mygo 将它打进 Mac 应用资源，iOS 工程引用同一文件。网页演示将它复制到站点根目录，可从演示页面页脚打开。仓库根目录的 `THIRD_PARTY_NOTICES` 记录录音来源及许可证。

## English 练到哪、怎么拆

练习页顶栏「第 N/M 句 · 这句第 i/k 步」（一步也写 1/1），进度条按句分 M 段、当前句按已打完的步数填；中文上方不显示步骤格子；第一次碰到有单词或短语的句子，中文下方出说明卡，点「知道了」记进英语设置 `hideSplitHelp` 不再出。代码 `internal/features/english/steps.go`（`Boxes`、`Fills`，步骤只用于读屏和说明卡条件）、`internal/features/english/steps_view.go`（`topLine`、`topLabel`、`splitHelp`）、`internal/features/english/texts_steps.go`；测试 `internal/features/english/steps_test.go`（`TestStepBoxesAndFills`，`HEYA_SHOT=<目录>` 时 `TestStepShots` 出图）。

## English 同伴（ 第一期）

功能仍只用 FeatureContext / features.Context。请求层仅对 GET `/api/circle?app=<功能名>`、POST `/api/circle/profile` 和 `/api/circle/prefs` 放行到通用接口，其余继续走插件代理。未接云端（me=null）隐藏同伴栏；列表按服务端顺序，每 30 秒在可见时刷新，失败清空。首次起名提交 name、hidden=false，设置可改名字、隐身和提醒。typing 每句生成 UUID，传输失败重试一次并复用原请求体。练习回入口保留进度并标为 idle；练完一组发送 session done=true。

Mac 的 notice SSE 复用现有 mygo 系统通知，不因 App 在前台而过滤；仍服从系统权限，无新增脚本和对话框。iOS 沿用忽略未知事件。

## English 新建课程（ 第二期 C）

- 功能仅在 English 模块：`internal/features/english/build.go` 的 BuildState/BuildJob 与 Model，`build_panel.go` 的面板和来源区进度；只用 features.Context。
- POST `/api/packs/build` 带 requestID（新 UUID）、kind（text/scene）、value、场景 count（8–12、默认 10）。同一份输入网络失败后重试沿用 UUID；成功后下一次提交换 UUID。text 不发 count，按原文拆、最多 12 句；两框只用一个，限 1–4000 字符。
- 前台每 3 秒 GET `/api/packs/build`，离开取消轮询/读取并丢弃旧响应；回来重新读服务端进度。GET 404 隐藏入口、停止本轮轮询。done 后 GET `/api/packs`，失败下轮重试刷新；半成品不进入课程目录选择。
- failed 用固定错误码中文文案和重试按钮，POST `/api/packs/build/<id>/retry`，不依赖其响应体。提交结果不显示原始错误。模型、轮询和离线面板截图测试在 `build_test.go`。

## 一起练扔东西 v2

道具原生绘制按 `docs/design/english-throw-v2-demo.html` 的路径、缩放、飞行、物理和音效参数实现。`throw.go` 管状态，`throw_items.go` 道具，`throw_fx.go` 固定步长重力/碎渣堆积，`throw_sound.go` 合成短音，`throw_card.go` 卡片。五种道具含 coffee；花与咖啡不震、不留汁液；减弱动态效果不震。全部内容在功能目录内，颜色取传入主题（道具例外）。

批量操作、发送预演、礼物和最近 20 条记录放一起练卡；本机圆标计物件数（n），点后进入独立记录面板，不关当前练习。SSE 握手附加 X-Heya-Circle-Version: 2 提前登记能力；连接发现功能时发通用 connected 事件，English 仍立即 GET circle v=2；请求失败时显示错误，不回退旧协议；只使用 v2 数量和道具能力。收件按 ID 记 25 小时内存去重；未播放仍由 heya 落盘保障，实际绘制所有物件落地后才 POST seen，网络/5xx 在本机按 3 秒起翻倍、60 秒封顶重试；4xx 丢弃待发 ID 并停止到下次 connected，成功/重连清退避。

通用功能合同增加只读 `Context.WindowKey` 和 `OverlayMotion.OverlayOffset`；`internal/ui/presence.go` 查询 App 当前、窗口活跃和系统空闲时长（最多每秒查询一次），features 适配后给模块用。主窗口仅平移内容和 Overlay，不移动真窗口。未知 SSE 帧统一交 FeatureEvent，由注册的 Events 筛选；HTTP Plugin 白名单增加 v=2 查询和 seen。道具不依赖主体业务，iPhone 不变。

## English 课程目录

- Ava 声音引导：进入页面、窗口重新激活时独立请求 `/api/audio/voice`，不加入入口就绪等待。复查合并（评审要求）：同时最多一次在飞，进行中再触发只记一次，结束后补一次，慢响应下反复失焦/激活不堆积请求。只有合法的非 Ava (Premium) 响应才显示当前声音与下载步骤，错误/404 静默隐藏；安装后自动消失并切换音频缓存。「不再提示」存 `english.json` 的 `hideVoiceGuide`，不停止声音复查。见 `voice_guide.go`、`voice_guide_test.go`；系统设置深链和 macOS 26 下载界面仍待实际验收（受限环境 `open` 失败）。

入口改为课程→课列表；没有 course 的包归「自己做的」。默认 `/api/packs` 的 current；各课程中 current 那课排前，余下按课号，行上显示 position/count 百分比与 studied 次数。没有包时不提供空来源练习。`lessons.go` 管目录、组大小和 lesson 请求，`lesson_card.go` 管两级选择。难度初级/中级/高级/自定义，分别筛单词+短语+整句、短语+整句、整句、自选至少一种。组大小 5/10/20/整课（limit=0）/自定义 1…本课句数，和自选步型存 Settings。每次开始重读所选课 position（不采用旧 session 的 ids/index），按 pack/from/limit 取原顺序；每句打完记 position，最后一句发 done，小结显示学完一次。重新开始先 restart 再 from=0；再来一组重新读进度。保留 session 的活动和每日统计，以及所有打字页呈现与按键行为。新增测试 `lessons_test.go`，截图入口 `TestCourseEntryShots`。

## English 读取中能回首页

「读取中…」（Phase Loading 或入口未就绪）屏下方多一个小按钮「回到首页」（英文 Back to Home，文案 `texts.go` 的 `PageBackHome`），Esc 同理；侧栏关掉再开（`Shown`）在 Loading 时也回首页并重读入口。回首页后迟到的旧开始/接着练请求不能再拉回练习：`startLesson` 用 `roundEpoch` 代号，Home/Close 作废旧的。测试 `internal/features/english/loading_exit_test.go`。iPhone 同样处理，见 apps/ios 规格。

## 一起练投掷数量与间隔

本机后台与 Mac、iPhone 不限制三秒投掷间隔，客户端保留发送中防重复。`POST /api/circle/throw` 的 n 为 1..10 整数，默认 1；收件与汇总保留数量。Mac 有道具即可扔/送一筐（min(道具数,10)），按住 0.9 秒发送 min(道具数,3)。每打对一屏 +1、上限 10 不变；Mac 不再回退旧 heya 的单件协议。

### English 课程目录评审补齐

课程目录演示版同样提供 packs v2、按 from/limit（0 为整课）原序取句及 lesson 进度存储；回归测试 `web-demo/english/entry.test.mjs` 读取 `HEYA_ENGLISH_BUNDLE` 指向的 build.mjs 产物，使用内存 localStorage 验证刷新后的续练与 done/restart。

非法自定义句数在界面禁用开始；模型直接收到非法值也回到入口，不进入失败页。每句的 lesson 保存不依赖 typing 统计保存成功，统计失败仍保留保存错误提示。

## English 更多课程（ 第二期）

课程菜单最后一项「更多课程… / More courses…」打开商店，空课程入口显示提示和「去挑一门课」。每门课显示名称、简介、课数、句数、十进制 MB 大小；installed=0 显示下载，installed>0 且 update=true 显示更新，否则删除；可更新的已装课也可删除。删除先确认进度保留，重新下载能继续练。处理中转圈并禁用操作；失败用固定中英文提示和重试，不显示后台错误原文。

使用 GET /api/store、POST /api/store/install 和 /api/store/remove（JSON id）；当前实现按约定的同步 ok=true 响应完成，下载与删除后刷新 /api/packs，再刷新商店。目录刷新失败仅重试读取，避免重复操作。保留仍存在的选择；当前课被删除则选剩下第一门。列表失败保留上次内容并提供重试，缓存 error 提示也不阻止展示列表。

下载时限：后台 install 同步返回，6 路并发、整次 25 秒内（docs/heya-api.md），低于 heya 插件代理和 Mac HTTP 的 30 秒；超时整门不装，界面提示重试。

商店评审：只有成功读取且为空的课程目录才显示挑课引导；读取失败显示错误，重试可恢复。下载、删除即使失败也刷新商店列表，保留操作重试；成功后目录读取失败仍只重读目录。当前课移除后选择剩余课程，若无课程则退到自己做的首个 pack，均为空则清空选择。Mac 商店请求独立于练习串行队列，切课通过 SetSettings 存盘。

## English 按键特效

设置 → 手感 → 按键特效 / Key effect：冲击波粒子、经典 POWER MODE、小彩纸（默认）、小烟花、关。选中即在下面预览；系统减少动态效果时预览也关闭。旧设置缺失或未知 `keyEffect` 均迁移默认，`particles` 只控制答对彩纸。强度公式保持 1–5；光标出生、工具栏/键盘上沿裁切、不拦截输入，最多 500 粒，离页清空。仅 POWER MODE 每键整页抖 1–3 点 75ms。

## English 打字小猫（v2 换网页小样）

练习页格子区下方、工具栏上方一条「小猫道」（`catHeight`）：420 点宽的窗口 136 点高（`catLane`，和旧猫的道一样，所以上面的这句怎么记露出的内容和之前一样），猫和键盘都按道高等比缩放（420 宽时猫头约 76 点）；比 420 窄的页面按宽度缩到最少 110 点（`catLaneMin`），宽度不再把猫放大；窗口矮于 640 点时缩到 96 点、宽而矮时 74 点，把高度留给这句怎么记。窗口高到这句怎么记能完整显示之后（420 宽约 838 点起，`catTallFrom`）多出来的高度才分一半给猫（`catGrowPart`），最多 200 点（`catLaneMax`）。她占的是格子区下方自己的道，`slotsHeight` 只让出 74 点，多出来的高度从记忆卡的可见高度里来（卡本身可滚动），不压句子格子和工具栏。猫这一层 `IgnoreInput`、`AccessHidden`，不吃点击、不进读屏，读屏名只给测试找位置用（`CardsTypingCat`）。

猫的版本是老板认可的网页小样（`1247-精致小猫网页小样`）：上半身是半身贴纸图，五张 512×512 透明 PNG（平常、眨眼、开心、吃惊、睡觉）由 `cat_art.go` 的 `go:embed catart/bust-*.png` 打包，`ui.DecodeBitmap` 懒解码一次。图按 512 见方画，底边 71.5% 处（`catCutY`）被键盘盖住，图高 71.5% 以下是透明的；`catSceneH` 是键盘底边的高度，整块随猫道高度缩放。

键盘、前臂和爪子仍是代码画的，全部在图的 512 坐标系里（`cat_keys.go` 的 `catKeyboard`、`catKeys`）：60% ANSI 五排、每排 15u 宽，真实键宽（Esc 1u、Tab 1.5u、Caps 1.75u、左右 Shift 2.25/1.75u、Backspace 2u、Enter 2.25u、空格 6.25u），键帽白底、深描边、底边一道浅灰厚度、深色底壳，Esc 和 Enter 橙色，键上印小字母（宽键印 esc/tab/caps/shift/opt/cmd/fn，退格和回车画箭头，Esc 角上一个反引号）。键盘宽是切口处猫身宽的 1.6 倍，上沿盖在切口上方 8 个页面像素，底壳紧贴猫身不留缝。前臂从身体两侧、切口上方 0.08 图高的肩点伸出，粗约猫头宽的 0.16，外圈 2 像素 `#3d3434` 稍亮轮廓、肩口一个同宽的圆收口，末端收窄到腕口；爪子是直径 1.25u 的白圆，深描边、三条趾缝。待机时两爪搭在键盘上沿的深色边框上（爪底正好贴住数字行键帽上沿，不压任何键），x 在各自肩膀正下方略往内；睡觉时收到上沿边框中间。

按键（`noteCat`、`catKeyboard`）：字母和数字按真实指法分左右手（左手 `12345qwertasdfgzxcvb`，右手其余），退格和回车固定右手，空格和标点由离键最近的那只爪子按（`catPawFor`、`catPawKey`、`CatPawFor`）。爪子从当前位置 70ms 落到键中心偏上 20%（`catDropTime`、`catDropPoint`），落下时压扁 8% 回弹（`catSquashTime`）、整张脸 2 像素轻压（`catPressAt`）；那颗键下沉 1.5 像素、填主题绿（打错填 `col.Danger`）250ms（`catHitTime`、`catHits`），冒一颗绿色小星星（700ms，`drawCatStars`），从该键弹出一颗写着字母的小白键帽——340ms 上浮、停 700ms、300ms 淡出（`catCapPop`/`catCapHold`/`catCapFade`、`catCapTarget`、`drawCatKeycaps`；空格的长条只画一道短横，退格 ⌫、回车 ↵）。爪子落到键上后停 60ms，再 160ms 收回键盘上沿（`catHoldTime`、`catRetractTime`、`catPawAtPaw`）；一条按下的时间线是 70+60+160=290ms（`catPawTime`）。快速连打时新的一落从爪子当前位置直接去下一颗键，不先回待机位（`catArm.from`）。

表情（`catFaceAt`、`cat_art.go` 的 `catFace`）：随机眨眼，间隔 2.5–6 秒、每次 120ms（`catBlinkGap`、`catBlinksAt`，从这一轮开始算，同一时刻总是同一个结果）；整句打对换开心图 900ms 并轻跳一下（`catHopAt`，480ms：0 → -8px → 1px → 0）；打错换吃惊图 450ms 并左右抖 440ms（`catShakeAt`，±3px）；一轮开始或最后一次按键、打错、答对之后 8 秒没动静换睡觉图（`catStillAfter`），两爪收到上沿中间、头顶画静态小字 Zzz，`catPoseAt` 返回 `moving=false`，页面不再请求动画帧，再按键立刻醒来。系统「减少动态效果」时只换表情：不落爪、不压、不跳、不抖、不缩放缓动，`moving=false`（`catPoseAt` 的 `reduceMotion` 分支）。

设置 → 手感 →「打字小猫」默认开，旧设置文件没有这个字段也是开（`Settings.TypingCat`）；中英文案是 `CardsTypingCat`。旧的代码画猫和四排小键盘、键帽排一行的逻辑已删除。iPhone 同款见 apps/ios/docs/spec/english.md「English 打字小猫」（这一版只改 Mac）。
