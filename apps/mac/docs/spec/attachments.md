# 附件

## Heya Mac attachments

- ui_attach.go: each box (new task, a task, main chat) has an attachment strip
  keyed by its draft pointer, kept in memory while the owner looks elsewhere.
  Paperclip (system Open dialog, multiple), files dropped on the box, and a
  paste with no text (Finder files first, else a clipboard image as
  "Pasted image.png") add attachments; at most twenty (four before), past that says "Up to 20
  attachments". A 0-byte file is refused on the spot ("<name> is empty (0
  bytes), not attached"). UU远程's clipboard pastes an empty `.uuremote_…`
  placeholder and fills only the copy Finder pastes (UURemoteServer watches
  FSEvents), so that one says to paste it in Finder first. Each uploads at
  once; Send carries the IDs, may have no words,
  and stays off until every attachment is uploaded. A failed upload says why
  on the strip. Images up to 8 MiB with an image extension get a thumbnail
  (click opens it large); everything else shows name and size.
- heyaapi.UploadFile streams the file: the SHA-256 is computed first and signed
  (Signer.HeadersFor), the file is reopened for every attempt, and the name
  rides in the signed `?name=` query. UploadBytes does the same from memory.
- Main chat Outgoing and the task retry keep the attachment IDs, so a retry
  reuses the same clientId and IDs. Queue Edit puts a withdrawn message's
  images and files back into the box, already uploaded; images are fetched
  back for their thumbnails. Bubbles and the task timeline list attachments
  as text (file name and size, image count); the queue bar gives the count.
- Removing an attachment still uploading cancels the upload, so it never takes
  one of the 20 unused places; a failed one has Retry, which uploads it again
  in place. More than twenty (a taken-back message can bring them) keeps Send
  off and says how many to remove. Edit and Delete in the queue bar are off
  while a take-back is on its way.
- A box clears what it sent once the send succeeds: the words only if they
  are still the ones sent, and only the attachments sent, so what the owner
  typed or added meanwhile stays (new task, task message and its Retry). The
  main chat checks length and connection first (State.CheckMessage) and keeps
  the words with the reason under the box when it cannot send.
- A task message's outcome lands only on the task it was sent to: opening
  another task meanwhile leaves that box alone, and Retry there is a no-op.
- Uploads use their own HTTP client with no total timeout (the 30 s limit of
  ordinary requests would cut large files); the reply must come within a
  minute of the body, and the server drops a body idle for 30 s.
- Images a sent message carries (task timeline, main chat) show as tiles up
  to 240×320 fetched by `GET /api/attachments/<id>` (attachmentImages, once
  each); a click opens them large, one that cannot be fetched reads Image.
  Other files stay a line under the words.
- A thumbnail keeps only the pixels its tile needs on a Retina screen,
  upright as a JPEG's EXIF says, and the loaders off the main thread decode
  one picture at a time (thumbnail.go; a paste or a drop decodes at once): a
  message's picture keeps twice its tile's shorter side (480, or 236 for the
  squares of several; at most 480×1600 pixels, messageThumbBox), a report's
  fits 960×480, a pasted image's and a draft's 440×320 (: a tall or wide
  one kept fewer and showed blurred). A decoded screenshot is some 26 MB and
  its file some 5 MB, which mygo kept to decode again whenever the window let
  its textures go. The thumbnails keep at most some 48 MiB of pixels
  in all: past it, at the end of a frame and as one loads, those shown
  longest ago go, to load again if shown, and those the frame shows stay
  (trimImages). A click shows the thumbnail large at once and swaps in the
  picture read again (the file, the upload or heya) at full size
  (App.showImage); until it comes the view says Loading full size, and if it
  fails, that a preview shows, with Retry. An answer for an earlier opening
  is dropped (imageRequest). ← → and the bar's ‹ n / m › step through
  the pictures shown with it, each fit to the window, stopping at the ends
  (App.showImages,): in a task's timeline or the main chat all of
  theirs, the owner's and the reports' (App.gallery); elsewhere those of its
  message or strip. One never shown in its tile reads while the panel says
  so.
- Task detail: the timeline is a ui.List that follows its end, opens at the
  end and scrolls there again when the owner sends the task a message. Under
  it, over the box (taskFooter, as the main chat), sit the cards the task
  waits on, answered in place, and while it works its turn in the main
  chat's words: 「还在做（已 6 秒）· 最近：…」, the age moving on by itself
  (taskStepText), so neither scrolls away above old messages (  「授权也应该在会话底部」). A task not working says only 「最近：…」 if it
  still has a step.
- Each report says how long its turn took beside its label, 「Report 用时 11 秒
  15:02」. Read from the timeline alone (turnTimes): a
  turn starts with the earliest answered words before its report, but not
  before the report ahead of it, so words queued behind a turn do not count
  its wait; the running turn starts with its sending/sent words, likewise.
  Words of an interrupted turn start nothing; a report no words came before
  has no time. Under the step, the
  shell commands and agents the task left running in the background (the
  detail's `background`), even while it shows idle (taskBackgroundLines;
  , 2026-11-02「在干活的时候我需要知道在干什么活」):
  「● 后台在跑 N 个」, then one line each: 子代理 or 命令 in small grey (by its
  `kind`; none, from an older server, is a command), what it is for and how
  long it has run right after it, which moves on by itself (backgroundNext,
  as the main chat's round); a narrow pane cuts what it is for, never the
  time. Past six, the oldest five and 「还有 N 个」. A command is named by
  what the agent said it is for, the program only when it said nothing
  (「看不懂」); an agent by its Agent call's description. None,
  no lines.
  An idle task with such work (the list's `background`) reads Running
  with the spinner in its row and its header, not Done (taskStillRunning;
  ); resting on its row says what runs,
  「后台在跑：子代理 3 个、命令 1 个」 (taskBackgroundSummary). A server it left
  up (`service`: a dev server or watcher, by its description or command line;
  never by how long it runs,) is
  listed as 服务 but makes no Running: with only those the row reads Done and
  resting on it says 「后台在跑：服务 1 个」 (老板 「启动了个后台服务，
  就一直在 running，看起来就好像没干完似的」). New report, Needs
  you and Error still come first, and its box stays as for any idle task.
- Task timeline (「看不懂到底在做哪个任务，也不知道我发得消息发出去
  没有」): words still in the queue bar (the entry's `status` is queued and its
  `id` is in the bar) are not also in the timeline; the bar says what they wait on, the daemon's `waiting`
  in the iPhone's words: "Sending · waking the task up" with no turn open,
  "goes in at its next step" in a local Claude task's turn, else "goes in after
  this turn"; "Not sent yet" after ■. The server orders the timeline as the task took
  things in, so a report follows the words it answers; words the turn has now
  carry an accent "Working on this", words of a turn cut short "Interrupted",
  queued words not in the bar "Queued". A queue frame that changes the open
  task's items reads the task again, so words that went in show at once.
- Under the main chat's and a task's box, what is only shown (the folder,
  the model) is small quiet text with no box; a menu still has one. The model
  is said as people say it (modelName: claude-opus-5-5 is Opus 5.5,
  gpt-6.1-sol is GPT-6.1-Sol) with its tier after it ("Opus 5.5 · high"), with
  no "Seat · "; one it cannot name (a local model) or none shows the seat (「只是展示的话，小一点不需要框框」).
- A task's model there is what its session really runs on once the detail
  has it (`task.actual`,): "Opus 5.5 · max", and "Opus 4.8（被安全机制换的）· low"
  while the model is one Opus's safeguards put in; before that, or from an
  older server, the model and tier the task started with (taskModelName).
- An open task's model is a menu (taskModelChip):
  the one model picker ( 第 2 批, `ui_model_picker.go`): a search, the
  models used last and the starred ones (kept in `model-picks.json`), 全部
  and the task's Agent · provider groups on the left ( 确定; New task
  groups by maker), the models of each on the right (switched-off ones greyed
  with why), the chosen model's 思考深度 below and 管理模型…; picking a model
  keeps the task's tier. It goes
  to `PUT /api/tasks/<id>/seat`; the turn under way finishes on the old one,
  and a failure shows under the box as 「没换成：…」. A task with no seat, or
  no seats read yet, keeps the quiet text.
- A task another computer runs exactly (, `task.Selection` with no seat)
  shows that selection's model and tier and opens New task's maker → model →
  tier menu over that computer's own table (asked without New task's draft,
  `taskSelection`), with only the tiers that computer runs there ready; a pick
  goes to the same `PUT /api/tasks/<id>/seat` as a `selection`, and a failure
  shows under the box as above. A finished task keeps the quiet text. The lead
  and dispatch line under the box (dispatchLine) names that task's selection
  model, by the same name its model chip shows (selectionName), still with the
  dispatch switch — not the stand-in kind stored here. Only a task with neither
  a seat nor a selection falls back to its Kind.
- The task's folder chip :
  a folder heya guessed from what the task says reads "heya · 自动识别". An open
  task on this Mac opens a menu: its folder (marked 自动识别 while a guess;
  choosing it keeps it as the owner's), recent folders, Choose folder…; a
  pick goes to `PUT /api/tasks/<id>/cwd`, and the next turn starts a new
  session there. A failure shows under the box as 「没改成目录：…」. Done tasks
  and tasks on another Mac keep the plain chip.
  New task's Seat menu says what Default is: the Main chat's seat with its
  own tier ("Opus 5.5 · max"), as heya leads a task that names no seat from it,
  no longer "in dispatch order".
- Once a task has a report, its empty box has Do as suggested left of Send
  while the task is not at work: one click sends 按你的建议做 to that task, as
  a typed message would (composer.suggest; 「经常需要按照建议做」).
- The main chat's and a task's empty box have Continue and How's it going?
  left of that while not at work: one click sends 继续 or 怎么样了 there, the
  words in the tooltip as with Do as suggested (composer.asks;   「把怎么样了加到快捷栏」「再加个继续的按钮吧，都用英文」). No box shows a key hint by Send (  「这个提示可以去掉，所有会话框都去掉」); Return sends, Shift+Return breaks the line.
- ui_replies.go: words written for the owner to send back (「你两分钟内能做的：回『上线』」,
  「回『只拦密钥』或『保持现状』」, 「可以直接回：『…』」) are a button each under the
  message, the words on it (cut past 24 characters, whole in the tooltip). A
  click sends them as the box below would, to heya in the main chat and to the
  task in a task, and leaves what is in the box (老板 「你回复的时候，
  里面加一个按钮，点了后就类似我在会话窗口回复」). Only what was said since the owner
  last spoke there has them (heya's replies in the main chat, where a command
  counts as speaking; a task's reports and heya's word on them since the owner
  or heya last wrote to it), and only while nothing is at work, as Continue; a
  task's are held while a message to it is on its way, and closed tasks have
  none. replyChoices finds them, at most four: 回 at the start of a line, after
  a mark or after a word that keeps it the verb (你、就、直接、可以、在这里、然后、
  登录完、的话、21:00 前、或者、推荐…), then words in 「」 or 『』 on that line, with
  或、、、/ joining more. Not after an opening quote (写成「回「……」」), after a word
  telling what was said (返回、已改回、还没回、你之前回、不要回), or after a name
  and a space unless the clause says where (在 Main chat 回「…」 yes, Alex 回「…」
  no); never in quoted lines or code. Checked against heya's 1994 replies and
  task reports up to 2026-11-02: 446 offer at least one.
- heya's reply to task reports (an event with `tasks`) is a line per task in
  the chat saying what the reply says about it, the server's `taskLines`
  sentence beside the task number (「  会话详情停在页底：第二轮核对通过…」),
  not 「有新回报」 (「主会话现在我都不想看了」); tasks it says the
  same sentence of share a line (「  这批回报我核对完了：…」). Lines in
  a row are one block, each with its time, a click opening its first task
  (taskBlock). A server that sends no sentence still gets 「 <title> · 有新回报」.
  Since  the chat is 完整记录 in Settings and the sidebar row is 要事, so
  the sidebar no longer previews the chat's newest line; a task's approval
  (out event type approval with `approval.task`) is not in the chat at all,
  neither while it waits nor once settled: it is answered in the task's footer
  and in Needs you (chatShows). A settled card is a quiet centred line
  saying what it was about, the approval's summary or the question, then its outcome: 「关掉 · 过期没批，这条命令没有执行」,
  not 「heya 等你批准」 (settledLine; 「现在已经看不懂了」); one with
  neither says which card it was, 「 的审批 · 已批准」 (cardKind), as on iOS. A scheduled
  job's run is a quiet line 「定时任务 · GitHub 每日精选」 (the event's `schedule`),
  never its prompt in a bubble as if the owner had typed it; heya's reply follows
  as usual, and a long one to scheduled jobs shows only the start the server
  picked (the event's `excerpt`) with Show all, then Show less (heyaRow, kept in
  previewOpen under reply/<id> until the App quits;:
  only those fold, an answer to the owner is whole). An image heya sent shows under its caption as a thumbnail that opens
  large (attachmentImages, GET /api/attachments/<id>). heya's rows carry their
  time, how long the turn took after it on a reply with `took` (「15:03 用时 11 秒」,
  tookText, as a task's report), and 通知 for a notice, but no tag of where they were sent (nearly all go
  to the owner's channel); the owner's keep theirs. A new session heya starts on
  its own never reaches the chat (the server leaves it out; docs/app-api.md);
  the owner's /new still draws its divider. The reply is the task's `review`
  entry, drawn as Markdown under 「heya on the report」; one reply to several
  tasks comes with only the part about this task (the server's taskReplyPart;
  ). No 「heya 回复了」
  notification for these (「聊天上下文的消息太多了」). A task
  keeps one such line, at heya's newest reply about it: a new one moves it down,
  and a line about several tasks keeps only those with no later reply
  (latestReplies; 「这么多新回报」).
- Not covered offline: the real paste path (mygo.Clipboard needs the app).
