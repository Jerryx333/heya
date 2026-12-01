# 复盘

## Heya Mac review

- Only for the Mac on heya's own machine (docs/design.md「Mac App 的复盘页」,
  docs/app-api.md「复盘（仅本机）」). internal/heyaapi/review.go: Todos,
  CloseTodo, ReviewInfo, SearchReview, Projects, SaveProject, DeleteProject,
  DescribeProject, and
  IsLocalOnly for 403 local-only; internal/heyaapi/research.go: ResearchReports,
  ResearchReport, SaveResearch, DeleteResearch, StartResearch (a slug the
  server would refuse is never sent). Queries are built with url.QueryEscape and
  signed as sent; the project path goes in `?path=`.
- internal/appstate/review.go keeps ReviewView in the Snapshot. The group shows
  once GET /api/todos has answered (Ready); the first 403 local-only from any
  review route sets Hidden and nothing is asked again until a new pairing
  (connecting, pairing or Unpair reset it). Other errors keep the last list and
  say why. To-dos are read on connecting (loadInitial), after every `tasks`
  frame, when the main window shows again and when the page opens; nothing
  polls. Only the latest search or project list lands (sequence numbers).
- Outputs: internal/heyaapi/outputs.go reads GET /api/outputs (local
  only); internal/appstate/outputs.go keeps Outputs in ReviewView, read when the
  page opens. It is 要事 · 成果's first tab, 文件 ( 第 1 批; before, the
  Review group's first row), once GET /api/todos' pages has "outputs".
  Since  第 4 批 it is a table (file and its task, 时间, 大小, 打开 and a ⋯
  with preview, Show in Finder, the task, only its files), filtered from the
  tabs' row; 成果's tabs are segments with their counts, and its pages have
  no big title of their own. ui_outputs.go: one row per file
  (name; task, age, size or folder or「no longer there」), a click previews it
  with Quick Look (`qlmanage -p`), Open and Show in Finder go through
  mygo.Shell, the row drags the file out (transfer.FileData). A report with
  `outputs` shows「N outputs」under it, opening the page on that task (Show all,
  Open the task). The desktop actions are fields of outputsView that tests
  replace.
- Starters (, ui_starters.go): while GET /api/tasks has answered with no
  task at all (a friend's new heya; the owner's never), the New task form shows
  four fixed examples under the box: tidy a chosen folder (asks for the folder,
  starts there, plans before moving, never deletes), a check-up report of this
  Mac, a table of /Applications, and look something up (fills the box to
  finish). Their files go in ~/Heya, outside the folders macOS asks about.
- ui_review.go: the review pages. Since  第 1 批 there is no Review group
  in the column: the open to-dos are a section of 要事 · 要处理 (todosSection,
  「全部待办 ›」opens the whole page); Search, Projects, Research and GitHub are
  要事 · 成果's tabs (ui_highlights_frame.go); Toolkit is in Settings · 体检和反馈
  (「所有电脑 ›」opens the whole page). None of them join the arrow-key order:
  the arrows stop on 要事.
  - To-do: grouped by the origin's first word (the Mac or tool it was noted
    from; one starting with a digit, or none, is Other), open first in each.
    A row is「标题：详情第一行」; clicking shows the full detail and origin.
    Done asks for a note (default「老板在 App 里标记做完」) and closes it; items
    closed in the last 7 days are greyed with their note. No adding, editing
    or deleting.
  - Search: a field, 7d/30d/90d/365d (90 by default; choosing one re-runs a
    search), results as「来源 · 日期 · 目录」and the snippet. No jumping to the
    file yet. Until words are typed (and again once they are cleared) the
    latest 30 owner turns of the chosen days are listed, newest first, under a
    line saying how many of how many (). Before the first search, two lines under the field say what it
    searches (what was asked of Claude Code and Codex on which Macs) and after
    what time the next day a day's records are searchable; the Macs and the
    time come from GET /api/review (read when the page opens; a failure keeps
    what was read), else "your Macs" and "tomorrow morning", as with a heya
    older than that route. After a search they give way to the hit count.
    The subtitle counts the same Macs (one by name, two as "both Macs", more
    as "all N Macs", none yet as "your Macs").
  - Projects: list with a find field (the server's best five); a card opens an
    editor for name, path, summary and resources. Save replaces it whole; a
    changed path saves the new path, then deletes the old one (a failure there
    is reported, the new card stays). Delete asks first (App.ask, which
    tests replace).
  - Add (next to Find) is one click: the folder dialog (App.pickFolder,
    which tests replace), then straight to /api/projects/describe with no
    name (the folder's), which starts a task that reads the folder and
    writes the card. Nothing to type; cancelling does nothing. A refusal is
    said on the list (no such folder, heya's private folder, a card already
    there). On success the list says
    which task is reading the folder, and reads the cards again once that
    task has reported (or ended), from the `tasks` frames it already gets.
  - Describe again (card editor, next to Save) posts the same route with
    `again: true` for the card's path: a task rewrites the saved card,
    keeping what still holds (edits not saved are left behind; no question
    first). The editor closes and the list waits for that task as above.
  - Research (, docs/design.md「Heya 的 Research 页」,
    docs/app-api.md「Research（仅本机）」), the last row, note "Reports you
    asked for", in internal/pages/research/page.go: sample-research-tool's reports, read when the page
    opens (internal/appstate/research.go; same Hidden rule as the rest).
    - List: newest first, each row title, Draft/Published, its date (published
      or begun) and the question's first line. The find field narrows the
      list as you type, every word against title, question and slug; nothing
      is asked of heya. The subtitle counts reports and published ones.
    - New research opens a box for one question (the caret in it); Start
      posts /api/research, which starts a task that researches it up to the
      report's preview, publishing nothing. The list says which task is
      researching and reads the reports again once it has reported (or
      ended), as Add project does.
    - A report opens on what the list had, then its body (GET
      /api/research/<slug>) as Markdown. Open on site (published only) opens
      its address in the browser. Edit shows title, question and the Markdown
      body, which opens at its first line, also coming back to it from
      another page (mygo puts a new field's caret after its text, so the
      field is empty for a frame); Save sends all three (PUT), "Save & update site" on a published
      report, which deploys the site and may take a minute or two: those
      requests go by heyaapi's SlowHTTP (5 min, the rest 30 s). A failure keeps
      the fields open and says why (deploy failed: nothing changed). Delete
      asks first (App.ask) and says the notes go too, and for a published one
      that it comes off the site.
    - Publish (a draft) and Unpublish (a published one) sit next to Edit and
      ask first too. Publish posts
      /api/research/<slug>/publish: no tweet (the question says so; a tweet
      is still drafted in a session and approved on its own card), and a
      page not up 90 s after the deploy is published all the same, which the
      note says. Unpublish posts …/unpublish. After either the list is read
      again and the open report takes its state, dates and address from it.
    - Unpublish, and Delete of a published report, say what the site still
      shows as heya's check found it (researchTakedownNote): nothing; the old
      page in Cloudflare near heya's Mac until a local time (a pages.dev
      cache cannot be cleared); the cache not checked; or the site still
      serving it 90 s after the deploy. After a delete the note shows on the
      list. These writes use SlowHTTP like Save; a git commit that failed is
      said in red, the change kept. While the question is up no busy line
      shows (nothing runs until it is answered).
    - Choosing Research again goes back to the list, unless a report has
      edits not saved: then it stays open with them.
- The test fake answers local-only unless told otherwise, so other view tests
  never see the group.
