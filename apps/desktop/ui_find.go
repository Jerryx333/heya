package main

import (
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Find is ⌘K: one box over the window that searches everything, and ⌘F
// the same box on the conversation shown (老板 「cmd + k 搜全局，
// cmd + f 搜会话」). What the App has loaded answers as the owner types; heya
// answers for the rest (GET /api/search: the main chat as far back as kept,
// every task's whole timeline) once the typing stops, and the two are merged.
const (
	findHere = "here"
	findAll  = "all"
)

// findShown is the most results the box lists.
const findShown = 60

// findHit is one result: where it is, who said it and when, the words
// around the match, and what Enter opens. Rebuilt for every frame, never cached
// on App: who and non-task places follow the language of that frame. Task
// places contain only a raw title or folder, not a formatted task number.
type findHit struct {
	key     string // chat:<event>, task:<id>:<at>:<kind>: the same words from the App and heya
	place   string
	who     string
	at      int64
	snippet string
	closed  bool   // in a closed task: listed only when asked, after the open ones
	shut    bool   // in a closed task, the one shown too: says 已关闭
	dir     string // the task's folder, for the folders row
	task    int64  // the task it is in, 0 for the chat and sessions
	day     string // a work record's day (YYYY-MM-DD): it has no time of its own
	open    func()
	long    string // more of the words, for the side
	// more are the task's other hits, newest first, that onePerTask folded
	// into this one; the side lists them all with the row's own (	// 「点击后在右边展示吧，这样不影响查看多个」).
	more []findHit
}

// findSpot is a task entry or a session message a result opened: the
// conversation scrolls to it once, then rings it until until.
type findSpot struct {
	sel      string
	at       int64
	kind     string // a task entry's kind
	seq      int    // a session message's
	scrolled bool
	until    time.Time
}

// findTerms are the query's words, folded; every one must be in a match.
func findTerms(query string) []string {
	return strings.Fields(strings.ToLower(query))
}

// findMatches says whether text holds every term, ignoring case.
func findMatches(text string, terms []string) bool {
	if len(terms) == 0 {
		return false
	}
	folded := strings.ToLower(text)
	for _, term := range terms {
		if !strings.Contains(folded, term) {
			return false
		}
	}
	return true
}

// findSnippet is text on one line around the first term found: some words
// before it and more after, with an ellipsis where it was cut.
func findSnippet(text string, terms []string) string { return findWindow(text, terms, 30, 140) }

// findLong is more of the words around the match, for the side that shows
// the chosen result's hits.
func findLong(text string, terms []string) string { return findWindow(text, terms, 120, 600) }

func findWindow(text string, terms []string, before, length int) string {
	line := strings.Join(strings.Fields(text), " ")
	runes := []rune(line)
	folded := []rune(strings.ToLower(line))
	if len(folded) != len(runes) {
		// A letter whose lower case is longer: keep the start.
		folded = runes
	}
	first := -1
	for _, term := range terms {
		if i := runeIndex(folded, []rune(term)); i >= 0 && (first < 0 || i < first) {
			first = i
		}
	}
	start := 0
	if first > before {
		start = first - before
	}
	end := min(len(runes), start+length)
	snippet := string(runes[start:end])
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(runes) {
		snippet += "…"
	}
	return snippet
}

func runeIndex(text, term []rune) int {
	if len(term) == 0 {
		return -1
	}
	for i := 0; i+len(term) <= len(text); i++ {
		match := true
		for j := range term {
			if text[i+j] != term[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// findSpans cuts a snippet into its words and its matches, the matches
// highlighted.
func findSpans(snippet string, terms []string, p kit.Palette) []ui.Span {
	runes := []rune(snippet)
	folded := []rune(strings.ToLower(snippet))
	marked := make([]bool, len(runes))
	if len(folded) == len(runes) {
		for _, term := range terms {
			t := []rune(term)
			for i := 0; i+len(t) <= len(folded); {
				j := runeIndex(folded[i:], t)
				if j < 0 {
					break
				}
				for k := range t {
					marked[i+j+k] = true
				}
				i += j + len(t)
			}
		}
	}
	var spans []ui.Span
	for i := 0; i < len(runes); {
		j := i
		for j < len(runes) && marked[j] == marked[i] {
			j++
		}
		span := ui.Span{Text: string(runes[i:j]), Color: p.Ink, Size: kit.FontBody}
		if marked[i] {
			span.Color, span.Weight, span.Background, span.Radius = p.InkStrong, 600, p.AccentSoft, 3
			if p.Dark {
				span.Background = p.Accent.Alpha(0.26) // the soft layer hardly shows on the dark ground
			}
		}
		spans = append(spans, span)
		i = j
	}
	return spans
}

// findPlace is the conversation shown, "" when the right column has none.
func (a *App) findPlace(s appstate.Snapshot) string {
	switch {
	case a.sel == selChat:
		return locales.FindMainChat()
	case a.selectedTask() != 0:
		id := a.selectedTask()
		for _, task := range s.Tasks {
			if task.ID == id {
				return locales.FindTaskTitle(fmt.Sprint(id), task.Title)
			}
		}
		return locales.FindTaskNumber(fmt.Sprint(id))
	case strings.HasPrefix(a.sel, "session:"):
		id := strings.TrimPrefix(a.sel, "session:")
		for _, session := range s.OwnerSessions {
			if session.ID == id {
				return sessionLabels(s.OwnerSessions).title(session)
			}
		}
		return locales.FindSession()
	}
	return ""
}

// openFind is ⌘K, the search of everything (老板 「⌘K 打开全局搜索，再
// 提供当前会话筛选」: a task's ⌘K searching only the task found nothing for
// another task's title), or ⌘F with here, this conversation when one is
// shown. Asked again while open, it keeps the words and changes the scope.
func (a *App) openFind(here bool) {
	scope := findAll
	if here && a.findPlace(a.state.Snapshot()) != "" {
		scope = findHere
	}
	if !a.findOpen {
		a.findPick, a.findAsked, a.findRecordsAsked = 0, "", ""      // asked anew: what heya has may have grown
		a.findClosed, a.findOnlyClosed, a.findDir = false, false, "" // closed tasks stay out until asked each time
		a.findMain, a.findRecords = false, false                     // so do the main chat and the work records
		if reviewShown(a.state.Snapshot()) {
			// What the work records cover, for their button's tip.
			ctx := a.context()
			a.run(func() { a.state.RefreshReviewInfo(ctx) })
		}
		// The words left from last time come selected: typing replaces
		// them, an arrow key keeps them.
		a.findSelect = true
	}
	a.findOpen, a.findScope, a.findFocus = true, scope, true
}

// openFindWindow is the menu's ⌘K and ⌘F, which may come with the window shut.
func (a *App) openFindWindow(here bool) {
	a.openMain()
	a.uiUpdate(func() { a.openFind(here) })
	a.stateChanged()
}

// findResults are the hits for the box's words in its scope, newest first.
// This conversation with none gives All's instead, findWider saying so.
//
// All lists open tasks first and leaves closed ones out unless Closed is on
//.
func (a *App) findResults(s appstate.Snapshot) []findHit {
	a.findWider, a.findHidden, a.findMainHidden, a.findRecordsHidden, a.findDirHits = false, 0, 0, 0, nil
	terms := findTerms(a.findText)
	if len(terms) == 0 {
		if a.findDir == "" || a.findScope == findHere {
			return nil
		}
		return a.shown(a.openFirst(a.folderTasks(s)))
	}
	here := mergeHits(a.findHere(s, terms), a.findRemote(s, terms, true))
	hits := here
	if a.findScope == findAll || len(here) == 0 {
		a.findWider = a.findScope == findHere
		if a.sel != selChat {
			dir := ""
			if s.Task != nil && s.TaskID == a.selectedTask() {
				dir = s.Task.Task.Dir
			}
			for i := range here {
				if here[i].place == "" && here[i].task == 0 {
					here[i].place = a.findPlace(s)
				}
				if a.selectedTask() != 0 && here[i].dir == "" {
					here[i].dir = dir
				}
			}
		}
		// Titles first, then the words, newest first.
		words := mergeHits(append(here, a.findChat(s, terms, locales.FindMainChat())...), append(a.findRemote(s, terms, false), a.findRecordHits(s)...))
		hits = a.recordsOut(a.mainChatOut(append(a.findTitles(s, terms), words...)))
		// The folders row follows the words and the open or closed choice:
		// each folder with how many of its tasks are listed (老板 「似乎
		// 目录是没有跟着筛选走？」).
		a.findDirHits = map[string]int{}
		for _, hit := range onePerTask(hits) {
			if hit.task != 0 && hit.dir != "" && a.findKeeps(hit) {
				a.findDirHits[hit.dir]++
			}
		}
		if a.findDir != "" {
			var in []findHit
			for _, hit := range hits {
				if hit.dir == a.findDir {
					in = append(in, hit)
				}
			}
			hits = in
		}
		hits = a.openFirst(onePerTask(hits))
	}
	return a.shown(hits)
}

func (a *App) shown(hits []findHit) []findHit {
	if len(hits) > findShown {
		hits = hits[:findShown]
	}
	return hits
}

// folderTasks are the tasks in the folder picked, newest first: picking it
// lists them with nothing typed (老板 「默认展开的目录选项…我点击就行了，
// 就不用在搜索目录」).
func (a *App) folderTasks(s appstate.Snapshot) []findHit {
	var hits []findHit
	for _, task := range s.Tasks {
		if task.Dir == a.findDir {
			hits = append(hits, a.titleHit(task, ""))
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].at > hits[j].at })
	return hits
}

// findKeeps says whether the open or closed choice lists a hit, as
// openFirst does.
func (a *App) findKeeps(hit findHit) bool {
	switch {
	case a.findOnlyClosed:
		return hit.shut
	case a.findClosed:
		return true
	}
	return !hit.closed
}

// findFolder is one choice in the folders row.
type findFolder struct {
	dir, label string
	open       int
}

// findFolders are the folders open tasks are in (closed ones' too when
// Closed tasks is on), the latest worked in first, at most findFolderShown;
// the one picked always stays, where it was.
func (a *App) findFolders(s appstate.Snapshot) []findFolder {
	if a.findDirHits != nil {
		return a.foundFolders()
	}
	latest := map[string]int64{}
	open := map[string]int{}
	for _, task := range s.Tasks {
		closed := findTaskClosed(task.Status)
		if task.Dir == "" || closed && !a.findClosed || !closed && a.findOnlyClosed {
			continue
		}
		latest[task.Dir] = max(latest[task.Dir], task.CreatedAt, task.ReportedAt)
		if closed == a.findOnlyClosed { // the number: open tasks, or closed ones when only they are listed
			open[task.Dir]++
		}
	}
	dirs := make([]string, 0, len(latest))
	for dir := range latest {
		dirs = append(dirs, dir)
	}
	sort.Slice(dirs, func(i, j int) bool {
		if latest[dirs[i]] != latest[dirs[j]] {
			return latest[dirs[i]] > latest[dirs[j]]
		}
		return dirs[i] < dirs[j]
	})
	if len(dirs) > findFolderShown {
		dirs = dirs[:findFolderShown]
	}
	if a.findDir != "" && !slices.Contains(dirs, a.findDir) {
		// The one picked stays, last, though only closed tasks are in it.
		if len(dirs) == findFolderShown {
			dirs = dirs[:findFolderShown-1]
		}
		dirs = append(dirs, a.findDir)
	}
	return folderLabels(dirs, open)
}

// foundFolders are the folders of the tasks the words found, under the open
// or closed choice, the most found first, with how many; the one picked
// stays though none is.
func (a *App) foundFolders() []findFolder {
	dirs := make([]string, 0, len(a.findDirHits))
	for dir := range a.findDirHits {
		dirs = append(dirs, dir)
	}
	sort.Slice(dirs, func(i, j int) bool {
		if a.findDirHits[dirs[i]] != a.findDirHits[dirs[j]] {
			return a.findDirHits[dirs[i]] > a.findDirHits[dirs[j]]
		}
		return dirs[i] < dirs[j]
	})
	if len(dirs) > findFolderShown {
		dirs = dirs[:findFolderShown]
	}
	if a.findDir != "" && !slices.Contains(dirs, a.findDir) {
		if len(dirs) == findFolderShown {
			dirs = dirs[:findFolderShown-1]
		}
		dirs = append(dirs, a.findDir)
	}
	return folderLabels(dirs, a.findDirHits)
}

// folderLabels names each folder by its base, its path when two share one.
func folderLabels(dirs []string, count map[string]int) []findFolder {
	bases := map[string]int{}
	for _, dir := range dirs {
		bases[filepath.Base(dir)]++
	}
	folders := make([]findFolder, 0, len(dirs))
	for _, dir := range dirs {
		label := filepath.Base(dir)
		if bases[label] > 1 {
			label = shortPath(dir)
		}
		folders = append(folders, findFolder{dir: dir, label: label, open: count[dir]})
	}
	return folders
}

// findFolderShown is the most folders the row offers.
const findFolderShown = 8

// openFirst keeps the open tasks' hits (and the chat's and sessions') in
// their order ahead of the closed tasks', which stay out unless Closed is on.
func (a *App) openFirst(hits []findHit) []findHit {
	var open, closed []findHit
	for _, hit := range hits {
		if hit.closed {
			closed = append(closed, hit)
		} else {
			open = append(open, hit)
		}
	}
	if !a.findClosed {
		a.findHidden = len(closed)
		return open
	}
	if a.findOnlyClosed {
		// By the task's real state: the task shown, though closed, is
		// listed with the open ones above (codex-sol).
		var shut []findHit
		for _, hit := range hits {
			if hit.shut {
				shut = append(shut, hit)
			}
		}
		return shut
	}
	return append(open, closed...)
}

// mergeHits is local then remote, each match once (the App's copy kept),
// newest first.
func mergeHits(local, remote []findHit) []findHit {
	seen := map[string]bool{}
	var hits []findHit
	for _, hit := range append(local, remote...) {
		if hit.key != "" && seen[hit.key] {
			continue
		}
		seen[hit.key] = true
		hits = append(hits, hit)
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].at > hits[j].at })
	return hits
}

// findRemote is heya's answer for the box's words, here only what is in the
// conversation shown; nothing while heya has not answered these words.
func (a *App) findRemote(s appstate.Snapshot, terms []string, here bool) []findHit {
	if s.Find.Query == "" || s.Find.Query != strings.TrimSpace(a.findText) {
		return nil
	}
	shown := a.selectedTask()
	tasks := a.findTaskInfo(s)
	var hits []findHit
	for _, hit := range s.Find.Hits {
		switch hit.Kind {
		case "chat":
			if here && a.sel != selChat {
				continue
			}
			who := assistantNameText()
			if hit.Who == "owner" {
				who = locales.FindYou()
			}
			id := hit.ID
			hits = append(hits, findHit{key: fmt.Sprintf("chat:%d", id), place: locales.FindMainChat(), who: who, at: hit.At, snippet: findSnippet(hit.Text, terms), long: findLong(hit.Text, terms), open: func() { a.openChatHit(id) }})
		case "task":
			if hit.Who == "title" { // Titles lead All's rows, never pretend to be timeline entries.
				continue
			}
			if here && hit.Task != shown {
				continue
			}
			place := ""
			if hit.Task != shown {
				place = hit.Title
			}
			task, at, kind := hit.Task, hit.At, hit.Who
			shut := findTaskClosed(tasks[task].Status)
			hits = append(hits, findHit{key: fmt.Sprintf("task:%d:%d:%s", task, at, kind), task: task, place: place, who: timelineWho(kind), at: at, snippet: findSnippet(hit.Text, terms), long: findLong(hit.Text, terms), closed: task != shown && shut, shut: shut, dir: tasks[task].Dir, open: func() { a.openTaskHit(task, at, kind) }})
		}
	}
	return hits
}

// openChatHit opens the main chat at an event heya found, reading the older
// pages it is in first.
func (a *App) openChatHit(id int64) {
	ctx := a.context()
	a.run(func() {
		a.state.LoadThrough(ctx, id)
		a.uiUpdate(func() {
			for _, event := range a.state.Snapshot().Events {
				if event.ID == id && event.Excerpt != "" {
					a.previewOpen[fmt.Sprintf("reply/%d", id)] = true
				}
			}
			a.showChatEvent(id)
		})
	})
}

// openTaskHit opens a task at an entry heya found, its timeline read from
// there on when the entry is older than the last 50.
func (a *App) openTaskHit(task, at int64, kind string) {
	a.state.ShowTaskFrom(task, at)
	if a.sel == taskSel(task) {
		ctx := a.context()
		a.run(func() { a.state.RefreshTask(ctx, task) })
	} else {
		a.selectTask(task)
	}
	a.findSpot = findSpot{sel: taskSel(task), at: at, kind: kind}
}

// askFind asks heya for the box's words once the typing has stopped a moment.
func (a *App) askFind(c *ui.Context) {
	query := strings.TrimSpace(a.findText)
	if query == "" {
		return
	}
	ctx := a.context()
	if query != a.findAsked {
		if wait := a.findTypedAt.Add(findPause).Sub(time.Now()); wait > 0 {
			c.After(wait + 10*time.Millisecond)
			return
		}
		a.findAsked = query
		a.run(func() { a.state.Find(ctx, query) })
	}
	// The work records once per words, and once more when the to-dos come
	// in after the words were asked (复核): only heya's own Mac has them.
	if s := a.state.Snapshot(); reviewShown(s) && a.findRecordsAsked != query {
		a.findRecordsAsked = query
		// The box opened before the to-dos were read had no tip to show yet (复核).
		if s.Review.Info.At == "" && len(s.Review.Info.Machines) == 0 {
			a.run(func() { a.state.RefreshReviewInfo(ctx) })
		}
		// Its place among the searches is taken here, in the typing's order,
		// not when the goroutine gets to run.
		search := a.state.ReviewSearcher(query)
		a.run(func() { search(ctx, findRecordDays) })
	}
}

// findRecordDays is how far back ⌘K searches the work records: the longest
// the 搜索 page offered.
const findRecordDays = 365

// findRecordHits are the work records heya found for the box's words; nothing
// while it has not answered these words.
func (a *App) findRecordHits(s appstate.Snapshot) []findHit {
	r := s.Review
	if !reviewShown(s) || r.Searching || r.Searched == "" || r.Searched != strings.TrimSpace(a.findText) {
		return nil
	}
	var hits []findHit
	for _, hit := range r.Search.Hits {
		// The folder from the header (「Codex · ~/code/heya · main · …」); the
		// day is in the time column already.
		title := locales.FindModalRecords()
		if parts := strings.Split(hit.Header, " · "); len(parts) > 1 {
			title = locales.FindModalRecordTitle(parts[1])
		} else if hit.Header != "" {
			title = locales.FindModalRecordTitle(hit.Header)
		}
		var at int64
		if day, err := time.ParseInLocation("2006-01-02", hit.Date, time.Local); err == nil {
			at = day.UnixMilli()
		}
		hits = append(hits, findHit{
			key: fmt.Sprintf("record:%s:%s:%d", hit.Source, hit.Date, hit.Line), place: title,
			who: hit.Source, at: at, day: hit.Date, snippet: hit.Snippet,
		})
	}
	return hits
}

// recordsOut leaves the work records out of All unless 工作记录 is on,
// counting them for its button.
func (a *App) recordsOut(hits []findHit) []findHit {
	// A folder or 只看已关闭 lists tasks only: no records, and none counted
	// on a button that would list nothing (复核).
	tasksOnly := a.findOnlyClosed || a.findDir != ""
	if a.findRecords && !tasksOnly {
		return hits
	}
	var kept []findHit
	for _, hit := range hits {
		if hit.day != "" {
			if !tasksOnly {
				a.findRecordsHidden++
			}
			continue
		}
		kept = append(kept, hit)
	}
	return kept
}

// findRecordFailed is why the work records were not searched for these
// words, when they were asked and failed.
func (a *App) findRecordFailed(s appstate.Snapshot) string {
	r := s.Review
	if !reviewShown(s) || r.Searching || r.SearchErr == "" || a.findAsked != strings.TrimSpace(a.findText) {
		return ""
	}
	return r.SearchErr
}

// findPause is how long the typing stops before heya is asked.
const findPause = 300 * time.Millisecond

// findTitles are the tasks and sessions whose titles (a task's folder, a
// session's repo and last words) hold the words; a hit opens it. A task
// found by its folder names the folder.
func (a *App) findTitles(s appstate.Snapshot, terms []string) []findHit {
	var hits []findHit
	tasks, seen := a.findTaskInfo(s), map[int64]bool{}
	// Keep loaded titles in their existing order when the remote answer arrives.
	for _, listed := range s.Tasks {
		task := tasks[listed.ID]
		title := task.Title
		if !findTaskMatches(task.ID, title+" "+task.Dir, terms) {
			continue
		}
		place := ""
		if !findTaskMatches(task.ID, title, terms) {
			place = filepath.Base(task.Dir)
		}
		hits = append(hits, a.titleHit(task, place))
		seen[task.ID] = true
	}
	if s.Find.Query == strings.TrimSpace(a.findText) {
		for _, hit := range s.Find.Hits {
			if hit.Kind != "task" || hit.Who != "title" || seen[hit.Task] {
				continue
			}
			task := tasks[hit.Task]
			place := ""
			if !findTaskMatches(task.ID, task.Title, terms) {
				place = filepath.Base(task.Dir)
			}
			title := a.titleHit(task, place)
			hits = append(hits, title)
			seen[hit.Task] = true
		}
	}
	labels := sessionLabels(s.OwnerSessions)
	for _, session := range s.OwnerSessions {
		title := labels.title(session)
		if !findMatches(title+" "+session.Repo+" "+session.Summary, terms) {
			continue
		}
		hits = append(hits, findHit{place: locales.FindSessionRepo(session.Repo), who: agentName(session.Agent), at: session.Since, snippet: findSnippet(title+" — "+session.Summary, terms), long: findLong(title+" — "+session.Summary, terms), open: func() { a.selectOwnerSession(session) }})
	}
	return hits
}

// titleHit is a task as a result: its title, opening it.
func (a *App) titleHit(task heyaapi.Task, place string) findHit {
	id := task.ID
	return findHit{task: id, place: place, who: taskWord(task), at: max(task.CreatedAt, task.ReportedAt), snippet: task.Title, closed: findTaskClosed(task.Status), shut: findTaskClosed(task.Status), dir: task.Dir, open: func() { a.selectTask(id) }}
}

func taskWord(heyaapi.Task) string { return locales.FindTask() }

// hitWhen is when a hit was: a work record's day, else its time.
func (a *App) hitWhen(hit findHit) string { return a.findWhenDay(hit.at, hit.day) }

func (a *App) findWhenDay(ms int64, day string) string {
	if day != "" {
		if at, err := time.ParseInLocation("2006-01-02", day, time.Local); err == nil {
			now := a.now()
			if at.Year() == now.Year() {
				return at.Format("01-02")
			}
		}
		return day
	}
	if ms <= 0 {
		return ""
	}
	at, now := time.UnixMilli(ms), a.now()
	if y, m, d := at.Date(); y == now.Year() && m == now.Month() && d == now.Day() {
		return clockOf(at)
	}
	if at.Year() == now.Year() {
		return stampOf(at, "01-02 15:04")
	}
	return at.Format("2006-01-02")
}

// openHit opens a result and shuts the box.
func (a *App) openHit(hit findHit) {
	if hit.open == nil { // a work record: there is nothing to open
		return
	}
	a.findOpen = false
	hit.open()
}

// findRings says whether the conversation's entry is the one a result
// opened, scrolling to it the first time: scroll is called with nothing
// when it is.
func (a *App) findRings(sel string, at int64, kind string, seq int, scroll func()) bool {
	spot := &a.findSpot
	if spot.sel != sel || spot.at != at || spot.kind != kind || spot.seq != seq {
		return false
	}
	if !spot.scrolled {
		spot.scrolled = true
		spot.until = a.now().Add(2 * time.Second)
		scroll()
	}
	return a.now().Before(spot.until)
}

// expireFindSpot drops the spot once its ring is over, and redraws then.
func (a *App) expireFindSpot(c *ui.Context) {
	spot := a.findSpot
	if spot.sel == "" {
		return
	}
	if spot.sel != a.sel {
		a.findSpot = findSpot{}
		return
	}
	if !spot.scrolled {
		return
	}
	if wait := spot.until.Sub(a.now()); wait > 0 {
		c.After(wait + 10*time.Millisecond)
		return
	}
	a.findSpot = findSpot{}
}

// ringed is a found entry's look: a soft accent band behind it.
func ringed(e ui.Element, p kit.Palette, on bool) ui.Element {
	if on {
		e.Background(p.AccentSoft).Radius(kit.RadiusControl)
	}
	return e
}
