# 会话与搜索

## Heya Mac sessions

- Sessions uses the signed owner-session HTTP contract in docs/app-api.md.
  appstate polls every 15 seconds while connected, cancelling polling on SSE
  disconnect; the heyaapi connection callback covers its internal reconnects.
  A heya that pushes the list (the `sessions` frame,) is polled no more:
  once a stream sent one, pollSessions skips GET /api/sessions on that
  stream (GET /api/seats/status likewise after a `seat-status` frame); each
  new stream requests the lists until its own frame comes: the current daemon
  registers push subscribers through these GETs, and a failed first request must retry.
  Frames go through applySessions (newlyDone notices), taken as read 5 s before arrival.
  Snapshots include sessions, unreachable hosts and waiting sessions in the
  Needs you count. Only done sessions are marked seen, with their exact since.
- ui_sessions.go adds a collapsible navigation group and a detail pane. The
  group says Loading… until the first list arrives, and a failed refresh says
  why with Retry (the list shown is then the last one read), so a failure is
  never a plain "No sessions". An unseen done session's New is the accent pill.
  Rows (, after Ikaga) sit under a folder header per repo
  (a tinted band with the name in bold, so it never reads as a row), the
  repos in the order of their names: a 32-point square with a thin
  border (a check when done, a spinner while working, Lucide's raised hand
  while waiting; the border and icon take the accent while it waits or is
  done and unseen), then three lines: the session's title (heya's `title`,
  the owner's first words, or else the agent and `#` with the first four
  characters of the session ID) and the time; the summary (the last words,
  or the command in monospace while it waits on Bash); and a chip saying the
  state in words (Done, Done · New, Working, Approve command, Answer
  question, Confirm plan, Approve edit) with the agent as a 13-point mark
  (Claude's burst, Codex's brackets; the name on hover);
  the Mac's name shows only when the list spans more than one. Done sessions
  already seen fold under "Earlier · N", under their folder headers too,
  closed by default, and leave arrow navigation while folded. A session
  opened while the App runs (App.openedHere), or open now, never folds, even
  when a turn ends while it is open (a new since, seen at once: keyed by since
  it folded and came back with every turn); within a repo rows sort waiting,
  working, done, newest first, so seen or not never moves a row (heya's own
  order puts unseen first and would move it on the next refresh).
  A turn that ends between two lists (done and unseen, not done at that
  since before; one not listed before only if it ended after that list was
  asked for; never on the first list) is a desktop notification,
  "Claude 完成了 · repo" over the session's title, unless Heya is in front
  with that session open; clicking it opens the session (showSession).
  Waiting sessions also appear in Needs you, whose row owns the highlight and
  arrow navigation. Session rows participate in Tab like existing navigation.
- Task page terminal : the task header has an Open in Terminal
  button and no preview,
  hidden unless Settings → 主题 → 任务页 shows it (「这个默认隐藏吧」).
  The click reads `GET /api/tasks/<id>/terminal` once through
  `State.ReadTaskTerminal`; nothing reads it in the background. Open in
  Terminal writes a self-deleting `.command` file and `open -a Terminal` runs
  it (`HC_SESSION=<s> <bin> attach <name>`, over `ssh -t` for a task on another
  Mac); with Ghostty installed an osascript tells Ghostty to open the window
  instead (Apple Events, Heya's Automation grant; Settings → 权限 shows it,). When no terminal runs, heya's `host` is not this Mac
  (Heya over a tunnel) or the task's Mac is no longer set up, the header says
  why under the task's line.
- 会话页只读：`ShowTerminal` 现在仅启动会话记录读取，每秒请求
  `/api/sessions/<id>/messages`；切走、隐藏、解绑和退出会取消读取。
  已完成或 App 在后台时按 `pace` 降频。保留 ETag、304、重连失效、
  403/404 停读与 generation 隔离，旧请求不能覆盖新打开的会话。
  接口版本被拒期间读取暂停，版本复核通过后已打开的会话自动恢复读取（`reopenTerminal`）。
  消息继续显示文字、引用、历史附件、图片、命令折叠、思考折叠、搜索定位和复制；
  无记录时显示原因及最后摘要。保留状态、已读标记、通知和派单状态。
  移除打开/关闭终端、终端画面切换、发话、停止、批准、
  引用回复菜单和 pending 气泡；已移除专用终端客户端。会话模型无需终端句柄，
  只上报 hook 停止写入句柄。已有历史附件依然可读。
- API major 1：复盘可选页只按服务端 pages 显示；复盘/要事必需路由失败不再静默
  当作旧后台；任务是否仍在工作只读 moving；英语互动只发 v2，不回退旧协议。
  task-options 的 404 仍表示当前后台没有模型目录，继续允许座位菜单。

- scripts/update-local.sh signs with a fixed Apple Development identity
  (HEYA_SIGN, else the one remembered in ~/.config/heya/signing-identity,
  else the first valid one, then remembered), so the keychain's "Always
  allow" survives rebuilds; ad-hoc signing is the fallback with a warning.
- Heya for friends is signed with the Developer ID by scripts/build-dist.sh
   and keeps the credentials and the cloud session in the keychain,
  under items of its own ("friend-credentials", "friend-cloud": keychainPrefix
  in dist_build.go), which no ad-hoc version used, so no update asks for the
  password. Its ad-hoc versions (and ad-hoc trial builds, HEYA_DIST_SIGN=-)
  kept them in ~/.config/heya/credentials.json and cloud.json
  (internal/credfile) instead: the keychain takes each ad-hoc update for
  another App and asks for the password (, decided). The file is
  0600 with no ACL, read only as a file (no symbolic link, no FIFO). The
  switch is credentials.go's credentialsInFile, written by build-dist.sh into
  dist_build.go; without a home directory they stay in the keychain. The
  first Developer ID version moves the files into the keychain at launch
  (moveCredentialFiles: saved, read back, then the file deleted), the same
  device and key, so the friend stays paired and signed in; a file the
  keychain did not take stays in use and is moved at the next launch.
  Updating from a build that kept them in the keychain pairs again on its own.
- Heya for friends sends crash reports and feedback (
  internal/report, ui_report.go) to reportURL, which build-dist.sh writes
  into dist_build.go; the owner's builds have neither. After a crash the next
  start asks once, over any page (the first-run guide and pairing too);
  Send or Don't Send is kept in ~/.config/heya/crash-reports and Settings'
  Feedback tab switches it; Escape sends nothing and keeps nothing. With on,
  the newest three crash logs and the end of heya.log go in the background;
  one the relay could not take now is tried at the next start, one it
  refused is not. Help → Send Feedback… sends the user's words, with the end
  of heya.log unless unticked, as written (over 32 KiB the dialog asks for
  fewer words, it does not cut). Only what is known to hold nothing of the
  user's goes: of a Go crash log the runtime's words and the stacks (a
  panic's value only in a form the runtime makes, without type names), of
  macOS's report the fields of the crash, field by field at every depth
  (no names of threads or queues, no paths, no reasons in words; one that
  is not JSON goes not at all), of heya.log the fields Heya logs that hold
  no text and of an error only how one of Heya's own starts, its HTTP
  status, heya's code when Heya knows it and the kind of network trouble. Then the home folder's name, what follows ? in an
  address and other machines' IP addresses come out of that.
- Feedback the AI drafted (decided, ui_feedback_card.go,
  internal/report/ai.go): heya's `feedback` frame lists the drafts its AI
  made (`heya feedback draft`, sent only by a heya run from Heya's engine).
  With a reportURL Heya shows the oldest on a card over any page: heya's
  words scrubbed again (report.Scrub), which Heya, system and Mac, and the
  last 40 lines of heya.log cleaned as Send Feedback's are; the report is
  built once when the card shows, and 发给开发者 sends exactly it as a
  `feedback` report, then POSTs `sent` to /api/feedback/<id>. 不发, Escape
  or a click outside POST `dismissed` and send nothing. A failed send keeps
  the card with the reason. Until heya takes the word it is kept in
  ~/.config/heya/feedback-owed and told again at the next start, so a sent
  draft never shows or goes twice. The owner's builds show no card.

## Heya Mac drafts survive a restart

- drafts.go (「我希望在这里输入的消息，不应该因为重启了就消失」):
  the words in the main chat, the new task form, each task's and session's
  box and a question or plan card's answer go to ~/.config/heya/drafts.json
  (0600, through a temporary file). mainView keeps them after every frame:
  only when they changed, written off the main thread, the newest winning;
  OnWillQuit writes the last of them before the App goes, so
  update-local.sh's quit loses nothing. ready() reads them back before the
  window opens; a missing or unreadable file is empty boxes.
- Only boxes with words are kept: a send or an emptied box drops its entry,
  and a card's entry goes once the card is answered. Attachments are not
  kept. Tests leave App.drafts nil, so they never touch the real file.

## Heya Mac 会话底栏

- 输入框下方只显示「由 <主导> 回答 · 允许派单／禁止派单」，不再显示派单活动、刚完成和今日单数。主会话读取 MainSeat，任务读取自己的 Seat（旧任务回退 Kind），Sessions读取 Agent；跨电脑 exact 任务本机没有 seat，主导按它的 selection 模型名显示（和模型按钮同名，selectionName），仍带派单状态，不回退到本机占位的 kind（codex），也不隐藏这一行；只有既没 seat 又没 selection 才回退 Kind。派单开关读取 SeatStatus.Dispatch.Off，未加载不推断为允许。侧栏在途计数保留。
- 复用现有刷新，无新增接口、轮询或开关写入；这里显示全局派单开关，不展开任务各角色的授权名单。

## Heya Mac 输入补全

- 共用 composer（主聊天、新任务、任务）在光标位于正文末尾、
  没有选区、未组字且输入非空时显示灰字后缀。Tab 或 → 接受整条建议并把
  光标放到结尾；Esc 先关闭建议且保留焦点，修改正文后重新匹配。没有建议时
  保留原来的键盘行为；组字时不接管 Tab、→、Esc。
- `completion.go` 仅在内存里索引客户端已经加载的老板历史（主聊天的 App /
  Discord 入站、任务 owner 条目、当前本机会话 owner 条目），不额外请求
  历史、不调模型、不读 daemon 数据库、不落盘。每个来源最多取最新 2000 条，
  合计最多保留 32 个来源；解除配对时清空。助手、命令输出、定时任务、撤回消息
  不进入候选。按大小写敏感的完整前缀匹配，最近 30 天出现次数优先、最近使用
  时间次之，最后按文本排序保证结果稳定；完全相同的输入不再建议自己。
- `ui_completion.go` 使用现有 TextArea 的选区、组字状态和字体布局，单独绘制
  后缀（多行只预览首行、后缀直接换行则不建议）。
  灰字不进入草稿、剪贴板或发送内容；接受才写入全文。颜色沿用主题的次要正文灰色。
- 历史里没有匹配时用模型续写（`docs/design.md`「输入框灰字续写」）：
  同样的显示条件下、正文去掉空白至少 4 个字，停顿 `suggestDelay`（0.3 秒， 嫌慢从 0.6 秒改）后
  `POST /api/suggest`。`askGuess` 一次只留一个请求，新草稿取消旧的等待或请求；
  同一段草稿（`asked`）不再问。回答记在 `guessFor`/`guess`，老板顺着灰字往下打
  时显示剩下的部分（`guessAfter`），打了别的就不显示。没配模型（503 `busy`）、
  出错、空串都只是不显示。灰字按收下后的全文排版，只画光标右边和光标下面的行，
  过长时像正文一样折行，超出输入框高度的部分被裁掉。
- iOS 暂不接入：SwiftUI TextField 没有公开 marked text / 精确光标接口，
  可靠实现需改用 UIKit 输入组件，超出小改范围。

## Heya Mac 搜索（⌘K / ⌘F）

- 旧关闭任务：后台搜索任务标题（含编号、目录名）不受 `/api/tasks` 的 24 小时窗口限制。任务命中带 `status`、`dir`，`findTaskInfo` 优先取实时列表或详情的状态和目录，列表和详情外才取命中字段；closed/stopped 均为已关闭，筛选、开着的优先和目录计数口径相同。编号只整词匹配，标题时间用 max(createdAt, reportedAt)，后台返回后已加载任务不改用命中时间。目录名口径同任务列表。`who=title` 的命中合并到任务标题，直接打开任务页，不当时间线定位；正文预览仍跳到真实条目。`selectTask` 按编号读取详情，不要求任务在列表里。`find_closed_test.go` 覆盖列表外已关闭任务的两个筛选、目录计数、标题与正文去重和打开页面。

- ⌘K（File 菜单 Search…，窗口里输入框有光标时也行）在窗口上弹搜索框，一律搜「All」；
  ⌘F（Find in Conversation）搜「This conversation」（「cmd + k 搜全局，
  cmd + f 搜会话」；原来任务里 ⌘K 默认当前会话，搜别的任务标题什么都没有）。框开着再按，
  字留着、只换范围。没有会话时 This conversation 灰掉，⌘F 也是 All。当前会话没有命中时
  直接列 All 的结果，上面写 Nothing in this conversation. Matches in All:。
- 每个词都要命中、不分大小写；新的在前，最多 60 条。每条：谁说的、所在处（All 时）、
  时间（今天只写钟点），下面是命中处前后的一两行，命中的词加粗、底色高亮。
- 本地先搜 App 已有的：任务是加载的时间线，Session 是读到的对话（不含 Thinking），主聊天是
  已加载的页；All 还搜任务标题（含 #编号、目录）、Session 标题／仓库／最后的话。停手
  0.3 秒后问 heya（`GET /api/search`，appstate.Find，只认最后一次的答复）：主聊天保留的全部
  和所有任务的标题及完整时间线。两边按 key（`chat:<事件>`、`task:<编号>:<at>:<kind>`）去重、留
  App 自己那条，标题在前、其余新的在前。All 时每个任务只列一条（「每个任务只要一条就可以了」，`onePerTask`）：标题命中就是标题那条，否则是最新的那句，卡片右上写「N 处命中」；主聊天和 Session 的命中照旧一条条列，Closed tasks 的数字也按任务算。This conversation 只取 heya 结果里属于当前主聊天或
  当前任务的。heya 答不了（旧 heya 没有这个路由、断线）时只有本地的，主聊天有更早的页时提示
  Load earlier。主聊天（ 起在设置里的「完整记录」）的条目地点名写「主会话」，打开的也是它。All 默认不搜主会话：范围那行 Closed tasks 旁边有「主会话」开关，关着时写「主会话 · N」藏了几条、只有它命中时提示 Only the main chat matches，点一下才列出；每次重新打开搜索都回到不搜（「把主会话也做为可选项吧」「默认不搜，勾选了才搜」）。在主聊天里用 This conversation 照常搜它。
- 工作记录（「⌘K 搜工作记录」：原「成果 · 搜索」分页并进来，分页拿掉）：heya 本机的 Mac 上（`reviewShown`），All 的「包含」里「主会话」后面多一个「工作记录」开关，和主会话一样默认关、每次重开回到关，关着写「工作记录 · N」，只有它命中时提示「只有工作记录命中（N 条）」，开关的提示写搜的是哪几台 Mac、今天的记录几点后能搜到（`searchHint`，打开搜索时读 `GET /api/review`，那时还没读到的话打字问的时候补读）。打字时待办还没读到（还不知道是不是 heya 本机）的，读到后不用再打字，同样的词自动补问工作记录（`findRecordsAsked`）。问 heya 的同时问 `GET /api/review/search`（appstate.SearchReview，365 天，只认最后一次），没答完时「只有工作记录命中」先写「正在找」。每条工作记录一张卡：标题「工作记录 · 目录」，谁写那台 Mac 的名字，时间只写日期（`hitWhen`，今年的写月-日），和别的命中一起按新到旧，但工作记录只有日期没有钟点，按当天 0 点算，所以排在同一天的任务、主会话命中后面，同一天的几条照后台的相关度。它不是任务：选了目录、或任务选「只看已关闭」时不列，也不计数，这时不画「工作记录」开关（灰掉的开关在排版库里不显示提示，说不出原因）。主会话和工作记录都藏着又没别的命中时，一句话说两样各几条。工作记录没有会话可打开：右栏不画「去会话」「跳到这条」，写一句「只能在这里看」，文字可选中复制；回车不关搜索框。工作记录搜失败且开关开着时，在全部范围（或本会话没命中、改列全部）里，不管有没有别的命中，最上面都写「工作记录没搜成：原因」；本会话范围本来不列工作记录，不写。每次问都在打字的线程上先占好先后（`ReviewSearcher`），晚跑的旧搜索不会盖掉新的。不在 heya 本机（经隧道、朋友版）时没有这个开关，也不去问。
- All（含当前会话没命中、改列 All 时）默认不列已关任务：标题和 heya 找到的已关任务里的话都先
  藏起来，范围那行右边的「Closed tasks · N」写着藏了几条，点一下才列出，排在开着的后面
  （「开着的优先，关着的做一个选项，最好默认不列出来」）。每次重新打开
  搜索都回到不列；只有已关的命中时提示 Only closed tasks match。当前任务即使已关也照常搜。
- All 下面一行 Folders 默认展开：开着的任务所在的目录（Closed tasks 打开时也算已关的），最近
  动过的在前、最多 8 个，按钮写目录名和开着的任务数，同名的写全路径。点一下不用打字就列出这个
  目录下的任务，再打字就在里面筛（只留这个目录下任务的标题和话），再点一下取消；每次重新打开
  搜索都不选（「默认展开的目录选项…我点击就行了，就不用在搜索目录」）。打了字以后目录行跟着结果走：只列搜到的任务所在的目录，数字是按「开着的／含已关闭／只看已关闭」筛过后这个目录里搜到几个任务，多的在前；选中的目录即使没命中也留着（「似乎目录是没有跟着筛选走？」）。
- 弹窗固定 1040 宽（窄窗口按窗口收），左栏结果、右栏「命中预览」：左栏一个结果一张卡，第一行编号（等宽、浅）＋标题（加粗）＋「已关闭」＋「N 处命中」＋时间，第二行「谁 ＋ 摘要」；选中的卡左边一条主色竖条、主色描边。点左边只选中、在右边预览，不跳走。右栏列这个任务所有正文命中（不含标题，新的在前，多给些前后文、最多 10 行），右上「去会话」打开到最新那处，每条「跳到这条 ›」打开到那条。范围是「本会话／全部」分段开关，后面「任务」三档「开着的／含已关闭／只看已关闭」（「可以直接过滤出已关闭的吗」；默认开着的，「含已关闭 · N」写藏了几个；只看已关闭按任务真实状态筛，当前打开的已关闭任务也算；这时目录行只列有已关闭任务的目录，数字是已关闭的个数），再后面「包含 主会话」勾选开关；选了目录或只看已关闭却没命中时照直写「<目录> 下的已关闭任务里没有命中」这类话；弹窗里的文字统一中文，小字用 ink2 不用 ink3（暗色对比度）。
- ↑↓ 选、Return 打开、Esc 或点外面关，关掉不动右栏。heya 找到的主聊天老消息先
  LoadThrough 往前翻页到它；任务的条目先 ShowTaskFrom，这个任务之后的读取都带
  `?from=<at>`，换别的任务才忘掉。打开主聊天的一条走
  showChatEvent（heya 的回复也亮，折起的长回复先展开）；任务条目和 Session 消息记在
  findSpot，列表滚到它居中一次，并亮 2 秒浅主色底；Session 命中在折起的命令里时
  自动展开。All 里的任务、Session 标题直接打开那一项。

Claude 自动续接提示沿用 heyaNoteLine 小字行，note=auto-continue 时 heyaNoteText 原样显示后台 l10n 的一句话，不追加「Heya 补充」前缀；每个请求批次至多一条，确认送达才显示。
