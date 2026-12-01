# English

`project.yml` 将 `apps/desktop/resources/Mechvibes-LICENSE.txt` 打进 iOS 应用资源。Mac 和网页演示也使用这份 MIT 声明。

- English（ 定规则， 改版，设计见 `docs/design/app.md`「English 改版」）：底栏一格。入口卡：课程→课目录，默认 current，无 course 的包归「自己做的」；初级/中级/高级/自定义四档，一组 5/10/20/整课/自定义。按 `/api/packs` 的 position 和 `/api/practice?pack=<id>&from=<n>&limit=<n>` 原序练习，每句独立 POST `/api/lesson`，课尾 done、重新开始 restart；详见「English 课程目录」。练习页：顶栏 ✕、「第 N/M 句」细进度线、连击 ×N 和齿轮；中文钉在顶上（词、短语大字居中，整句小一号左对齐、均衡换行，长了缩）；格子每词一格、打进去的字 Geist 半粗、后面一个闪烁光标（减少动态效果时不闪）；提示层在格子上方（ 照 example.invalid，原来虚字在格子里分不清是输入的还是提示的）：每格的音标和答案小字，默认一直显示，设置可改成打字后藏起、当前格强调色下划线、没到的 ink3 下划线（主题线色太淡，看不见；图形要到 3:1）；判之前不分对错，整句判后错格红、同一句错到第 3 次起逐字母对比（错字划掉）并在下面用绿字写正确拼法，整句对了全部变绿并弹一下；每次输入字符在原格冒火花：按键间隔与现有答对连击共同给出 1–5 强度，party 每键 10–30 个半径 3–7 点的亮色实心圆，360° 散开，强度大于 3 时 30% 概率按强度 ×0.8 追加白金色 explosion；按 60fps 时间物理推进，总数最多 500，起点固定在原格中心，统一覆盖练习区并裁在工具栏上沿；彩纸关闭、减少动态效果或页面隐藏时不画；整句行距 22 点（34 点时「会不会拉的太开了」），短语的当前格下写词义（单词那一屏的中文就是它的词义，不重复）；超过 12 个词的整句分前后两半各一屏；整句打完再判（ 照 example.invalid，取代 的一格一判）：一格打满只跳到下一个还要打的格，打到全对的那一键立即过，没有可打的格了整句一起判，错格标红、光标回最左的错格；大小写和其它标点不算（词内撇号）；错格上打字先清空再打、退格删一个字并去掉错标、退格空格子回上一格；外接键盘空格跳一格（刚自动跳格后紧跟的那下不算）、最后一格按空格或回车交卷；一屏全对：绿、连击音、彩纸，再读一遍，0.5 秒后自动下一屏；绿着时点「下一题」直接走，仍算打对、连击不断；⌘← 回去重打的句子不重复记；离开页面（切走、切到后台）不再朗读，绿着的屏悄悄走到下一屏；系统开了减少动态效果时不晃、不撒彩纸、连击不跳，连击不加光晕；整句完成记一笔 `POST /api/typing`，每屏位置存 `POST /api/session`（一条一条按顺序发，等着的那条被后来的取代；✕ 时绿着的屏算做完，接着练从下一句起）；「接着练」先重读 `GET /api/packs` 的课进度，回到入口卡也重读（Mac 可能接着练过）；从中间接着练，完成页只算这次打的屏。底部工具栏 上一题/朗读/藏起答案/下一题（上一题 加，回上一屏重打，第一屏变灰），下面是页面自带的不透明键盘（不弹系统键盘、不经输入法），三排：字母两排、123 和字母和删除一排，照微信输入法一比一：大写、系统字体，浅色键带一点底边，123 和删除深一档、加宽，颜色从当前主题的底色和线色调出；键高 52 点，最下一排离屏幕底约 80 点、和系统键盘最下一排齐，不放空格和确认（：词打满自动跳格，没有可打的格了自动判，半截词交给工具栏的显示答案、下一题）；按住照输入法：字母、数字键往上冒出一个比键宽的头、里面是放大的字（顶排两头的往里偏，不出屏幕），删除、123 按住变亮、工具栏按住底色变深，松手才算按下；每个键和工具一按下就有轻震和按键音，快点也看得到变色。按键音在设置里选；开源版只随包附授权已核实的 8 个 Mechvibes Cherry MX 录音包（蓝、黑、棕、红轴，各 ABS / PBT），另有咔嗒、打字机、气泡、轻点四种合成音和「关」。默认轻点（tick），旧设置选了缺文件的录音包时回到默认，选中马上试听一声。字母键播放该字母的音，删除、回车、空格播放专用音，其他未映射键随机播放一个字母的音。`scripts/english-key-sounds.py` 将原件裁成每键最长 0.3 秒的片段，iPhone 使用 `Sounds/` 下的无损 ALAC CAF，和 Mac 共用 `english-keys.json` 索引。开源版随包附带 Kenney Interface Sounds（CC0）制作的六级升调连击音和整句完成音，格式为 MP3。对应文件缺失时静音。选中的包页面一出现就读进内存，按键时直接播。打错音可选 Duang、蜂鸣、关；旧版的开关值读进来，关的还是关，开的换成默认。外接键盘直接进格子，快捷键 ⌘' ⌘; ⌘→ ⌘← Esc。朗读用 Mac 做的 Ava（`GET /api/audio`），播放时不压低别的声音、静音键不挡；彩纸只在格子区。一组开始外壳收起底栏，✕ 回入口卡放出来；完成页：一次打对率、用时、连续天数、最后一句、再来一组/回到开始。设置（声音、彩纸、轻晃、连击、自动朗读、语速、遍数、提示、音标、词义）存本机 UserDefaults。演示：`-HeyaDesignDemo english -HeyaDemoPlugin <假服务> -HeyaEnglishDemo "word|@|@2|x"`。

- English 撇号：词内撇号（两侧都是字母或数字）占一格，`' ’ ‘ ‛ ′ ＇ ʼ` 统一成直撇号；词首尾撇号和其它标点仍忽略。输入完全不含撇号时允许省略，含撇号则须完全匹配；打满长度也按是否含撇号计算。整屏判对后补上漏打的撇号，判前不补；第三次判错后的逐字对照按同一省略规则对齐。iPhone 字母页不变；123 数字页第二排为 10 键 `asdfghjkl'`，无两侧 20 点缩进，与第一排同宽。撇号复用字母键的放大、按键音和震动，读屏名「撇号 / Apostrophe」。错词统计用原题的 `wordKeys` 保留旧键，进度不迁移。

## English 打字小猫

练习页键盘上方留一条 118 点高的「小猫道」，右侧一只代码画的原创矢量黑猫（黄绿大眼、白爪尖，不用任何图片或别人的猫）：猫头加身体在键盘上方露出整个上半身，矮键盘只挡住它的下半身，整块约 150 点宽（场景 192×136 设计单位，`EnglishCat.sceneW`/`sceneH`），不压句子格子和工具栏。它坐在一把代码画的迷你小键盘后面：深色底壳、下沿一条更深的厚度（`boardLip`），四排暖白键帽，键帽是小圆角方块（16 个字母宽，`boardUnits` 16、`capGap` 均匀缝隙），三排字母按真实 QWERTY 位置摆（`EnglishCat.rows`、`keyPoint`）、第四排是长条空格和两侧的键；键帽上不写字（没有数字行和 tab/caps/ctrl/alt 等文字），只留左上和右下两颗橙色点缀键；键盘宽约是猫身体宽的 1.3 倍。

画的细节：头稍宽于高（约 1.15:1）、两腮略鼓；耳朵是实心黑三角、底边宽、尖端略圆，底边压在头顶上和头融成一体（没有接缝，耳尖没有浅色高光），内耳只有一小块淡粉；身体是从键盘后面升起的梨形，肩膀圆润、颈部和头之间有自然收窄，和头同色；尾巴从身体右下伸出、根部粗末端渐细、末端微卷（`catTailPieces`、`drawCatTail`）；两条前腿是粗黑的整条腿，肩部从身体两侧长出来、比身体浅一档（`CatInk.armFur`），白爪尖是小圆加三道趾缝，不按键时两爪搭在键盘上沿；眼睛是黄绿大眼，瞳孔竖椭圆，每只眼右上角一颗小白点高光。

每个按键拍一下：QWERTY 左手区的键（`12345qwertasdfgzxcvb`）用左爪、右手区（`67890yuiophjklnm`）用右爪，空格、退格、回车和标点用与上一只相反的那只（`EnglishCatHands`）；连打时快速重来，不排队。按下的字母从小键盘对应键位弹出一颗白键帽（约 11 点，字母加粗、下面一点阴影），落在猫身体右侧、尾巴前方、键盘右上方的空位：一行最多 5 颗，再多的往上错开一步（`keycapSlot`、`capTier`、`capStep`），按打字顺序从左到右排，最新的在最右、旧的从最左淡出（`keycapRest`、`keycapHold`/`keycapFade`；`testKeycapRowOrder` 锁住顺序和位置），这一块本身不压胸口、前腿和键盘；空格是长条、退格是 ⌫（`keycapLabel`）。被按的键整颗填满主题绿（`Palette.online`）并压一颗约键宽的白色星星约 0.3 秒（`flashTime`、`drawCatLights`——腿压在键上时绿键和星星仍画在腿上面）；打错的那颗亮红（`EnglishCat.keyIsWrong` 判断，颜色 `Palette.danger`）。左半区的键左爪、右半区右爪，腿朝那颗键的位置伸出去再收回、远的键伸得更长（`EnglishCat.pose` 的 `reach`/`arm`/`target`、`reach(_:)`），瞳孔朝刚按的键方向偏。最后一次按键、打错或答对之后 8 秒内偶尔眨眼、尾巴慢摆（`EnglishCat.stillAfter`，8 秒），超过 8 秒没动静就静坐、瞳孔回正、`TimelineView` 暂停不再请求帧，再按键立刻恢复；整句答对眯眼弹一下；打错耳朵后压、抖一下。条带由格子区让出（滚动区相应变矮），小猫不盖住句子格子、键盘按键和工具栏，`allowsHitTesting(false)` 也不吃点击；系统「减少动态效果」或页面不在前台时整只静止（`EnglishCat.pose` 返回静止姿态）。设置 → 手感 → 「打字小猫」默认开，旧设置文件没有这个字段也是开（`EnglishSettings.typingCat`）；中英文案在 `EnglishText` 的 `typingCat`。Mac 同款见 apps/desktop/docs/spec/english.md「English 打字小猫」。

## English 练到哪、怎么拆

练习页顶栏写「第 N/M 句 · 这句第 i/k 步」（一步也写 1/1），进度条按句分段；中文上方不显示单词/短语/整句格子（「整句，单词什么的不要展示了」）；第一次练到有单词或短语的句子时出一次说明卡（UserDefaults `english.splitExplained`）。逻辑是纯函数 `EnglishQuestion.boxes`、`fills`，测试 `EnglishTests.testStepBoxesAndFills`。Mac 版同样做了（apps/desktop/docs/spec/english.md 同名一节）。

## English 同伴（ 第一期）

功能仍只用 FeatureContext / features.Context。请求层仅对 GET `/api/circle?app=<功能名>`、POST `/api/circle/profile` 和 `/api/circle/prefs` 放行到通用接口，其余继续走插件代理。未接云端（me=null）隐藏同伴栏；列表按服务端顺序，每 30 秒在可见时刷新，失败清空。首次起名提交 name、hidden=false，设置可改名字、隐身和提醒。typing 每句生成 UUID，传输失败重试一次并复用原请求体。练习回入口保留进度并标为 idle；练完一组发送 session done=true。

## English 新建课程（ 第二期 C）

- 建课独立在 `Features/English/EnglishBuild.swift`，通过 FeatureContext 调插件的 `/api/packs/build`；请求路径由上下文加 `/api/plugins/english`，不直接接入核心或 AI。
- POST 带新 UUID requestID、kind（text/scene）、value；同一份输入网络失败后点重试保留 requestID，成功后下一次提交换 UUID。scene 句数 8–12、默认 10；text 不发 count，按原文拆、最多 12 句。输入限 1–4000 字符、两框只用一个。
- English 在前台时每 3 秒 GET 建课列表；切标签、后台、离开停止并丢弃晚到响应。GET 404 隐藏入口并停止本轮轮询，重新进入再探测。半成品只在进度区，done 后 GET `/api/packs` 刷新课程目录；刷新失败后续轮询重试。重开页面从服务端取回进度。
- failed 显示固定错误码的中文解释，重试 POST `/api/packs/build/<id>/retry`（不依赖其响应体）；网络错误不显示响应原文。面板/来源区共用进度与错误展示。测试 `Tests/EnglishBuildTests.swift`，URLProtocol 离线打桩。

## English 课程目录（取代旧句子来源和三档入口）

`EnglishLessons.swift` 解码 courses/lessons、自己做的 packs、current；入口默认 current，课列表 current 优先，其余按 lesson 升序。显示 position/count 百分比和 studied 次数，无空来源或全部课程。`EnglishLessonControls.swift` 管 5/10/20/整课/自定义 1…本课句数和自定义单词/短语/整句（至少一种）；选择存在本机。四档初级、中级、高级、自定义与 Mac 一致。每次开始先重读所选包 position，再 GET practice 的 pack/from/limit；逐句 POST lesson 的 position，末句 done，小结显示完成一遍；重新开始先 restart，从 0 取题，再来一组接进度。session 只保留活动与每日统计，不再决定续练位置。APIClient.plugin 已通用转发这些路径，核心接口不新增。槽位、提示、声音与判断不变。离线回归 `Tests/EnglishLessonTests.swift`；DesignDemo english 自带课程目录假数据。

## English 读取中能回首页

loading 屏（转圈）下方一个「回到首页」按钮（英文 Back to Home），外接键盘 Esc（`.close`）也退出；回到页面（`shown`）时若在 loading 也回首页并重读入口。回首页后迟到的旧开始请求不能再拉回练习：`startLesson` 用 `roundEpoch` 代号，`home`/`close` 作废旧的。文案在 `Features/English/L10n/EnglishText.swift` 的 `backHome`；测试 `Tests/EnglishTests.swift` 的 `testHomeIgnoresLateRound`、`testShownWhileLoadingGoesHome`。Mac 同样处理，见 apps/desktop 规格。

## 一起练投掷数量与间隔

本机后台与 Mac、iPhone 不限制三秒投掷间隔，客户端保留发送中防重复。`POST /api/circle/throw` 的 n 为 1..10 整数，默认 1；收件与汇总保留数量。Mac 有道具即可扔/送一筐（min(道具数,10)），按住 0.9 秒发送 min(道具数,3)。每打对一屏 +1、上限 10 不变；旧 heya 的单件兼容不变。

任务撤销菜单：输入框旁「撤销 / Undo」点开两项：「撤销上一步 / Undo last step」（只撤 AI 最后一步，原话回到输入框）、「撤销上一轮 / Undo last turn」（撤掉这一轮，原话回到输入框）。分别按服务端 step/turn 可用性禁用。仅确认所选范围的工具；撤上一步无论是否首步均回填该轮原话，已有草稿时拼在前面；非首步仍保留会话和时间线里的用户原话；被撤范围在时间线隐藏，历史保留。Mac `taskUndoButton` / `undoTaskChoice` 与 `TestTaskUndoButtonAndDraft`；iPhone `undoRound` / `TaskUndoOffer.turnOffer` 与 `testUndoOfferAndReturnedDraftDecodeWithoutLosingWords`。

### English 课程目录评审补齐

非法自定义句数在界面禁用开始；模型直接收到非法值也回到入口，不进入失败页。每句的 lesson 保存不依赖 typing 统计保存成功，统计失败仍保留保存错误提示。

任务撤销自动叫醒与原因：最近老板请求之后的不同 promptId 自动叫醒属于该轮延续；撤一轮从用户原话行截断并隐藏其后时间线，撤一步仍定位最后一条 assistant，工具清单覆盖选定范围。offer 的 autoWakeups 统计所撤范围涉及的叫醒，确认追加次数，revision 绑定叫醒集合；最新老板请求优先。不可用 offer 返回逐条 reason，跨机透传执行端原因，两端灰按钮以中英文解释具体原因（Mac 悬停、iPhone 长按）；草稿和忙碌状态也说明原因。API 完整字段及代码见 docs/app-api.md「撤销任务上一步或上一轮」。不改分叉文件写法、不回退文件、不删历史。

## English 按键特效

冲击波 v2：固定浅色版蓝/黄/红/白配色与暖黄→橙→红 heat ramp，速度只放大数量；每 3 个现有按键发环，每到新的 25 答对连击档爆发一次（不增加独立计数）。逐键火星、十字、行内余烬；当前打字行上方两条热纹、向上细丝、下方一条波纹；单个旋转缩回的描边残影。热纹只画覆盖层，不改变文字颜色。

设置 → 手感 → 按键特效 / Key effect：冲击波粒子、经典 POWER MODE、小彩纸（默认）、小烟花、关。选中即在下面预览；系统减少动态效果时预览也关闭。旧设置缺失或未知 `keyEffect` 均迁移默认，`particles` 只控制答对彩纸。强度公式保持 1–5；光标出生、工具栏/键盘上沿裁切、不拦截输入，最多 500 粒，离页清空。仅 POWER MODE 每键整页抖 1–3 点 75ms。

`EnglishShockwave.swift` / `EnglishShockwaveDraw.swift` 提供冲击波参数、行热纹和原生字体轮廓；`EnglishSparkParticles.swift` 提供纯生成和按时间取样；`EnglishKeySpark.swift` 提供 Canvas、预览和轻抖。测试 `EnglishSparkTests`，许可见根目录 `docs/key-effects-licenses.md`。

## English 更多课程（ 第二期）

课程菜单最后一项「更多课程… / More courses…」打开商店，空课程入口显示提示和「去挑一门课」。每门课显示名称、简介、课数、句数、十进制 MB 大小；installed=0 显示下载，installed>0 且 update=true 显示更新，否则删除；可更新的已装课也可删除。删除先确认进度保留，重新下载能继续练。处理中转圈并禁用操作；失败用固定中英文提示和重试，不显示后台错误原文。

使用 GET /api/store、POST /api/store/install 和 /api/store/remove（JSON id）；当前实现按约定的同步 ok=true 响应完成，下载与删除后刷新 /api/packs，再刷新商店。目录刷新失败仅重试读取，避免重复操作。保留仍存在的选择；当前课被删除则选剩下第一门。列表失败保留上次内容并提供重试，缓存 error 提示也不阻止展示列表。

下载时限：后台 install 同步返回，6 路并发、整次 25 秒内（docs/heya-api.md），低于 heya 插件代理和 Mac HTTP 的 30 秒；超时整门不装，界面提示重试。

商店评审：只有成功读取且为空的课程目录才显示挑课引导；读取失败显示错误，重试可恢复。下载、删除即使失败也刷新商店列表，保留操作重试；成功后目录读取失败仍只重读目录。当前课移除后选择剩余课程，若无课程则退到自己做的首个 pack，均为空则清空选择。删除确认统一调用 EnglishStore.confirmRemoval。
