package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//: a parent in Needs you says which child put it there and why; a child's
// word on its parent's page says why it waits, or its column.
func TestTaskChildrenWords(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Status: "idle", DisplayState: "waiting", ChildNeeds: []heyaapi.TaskChild{{ID: 909, Title: "上线验收", Reason: "error"}}}
	if look := taskLook(parent, "waiting", true, true, testNow); look.stuck != "#909" || childNeedPill(parent) != "出错" || childNeedTip(parent) != "子任务 #909「上线验收」：出错" {
		t.Fatalf("stuck = %q pill %q tip %q", look.stuck, childNeedPill(parent), childNeedTip(parent))
	}
	if look := taskLook(heyaapi.Task{ID: 1, Status: "idle", DisplayState: "error", Stuck: "模型接口出错"}, "error", true, true, testNow); look.stuck != "模型接口出错" {
		t.Fatalf("an errored task keeps its own line: %q", look.stuck)
	}
	for _, c := range []struct {
		child heyaapi.TaskChild
		want  string
	}{
		{heyaapi.TaskChild{Column: "you", Reason: "card"}, "等你审批"},
		{heyaapi.TaskChild{Column: "you", Reason: "quiet-stuck"}, "卡住"},
		{heyaapi.TaskChild{Column: "you", Reason: "decide"}, "要你定"},
		{heyaapi.TaskChild{Column: "you", Reason: "halfway"}, "需要你"},
		{heyaapi.TaskChild{Column: "running", Reason: "background"}, "进行中"},
		{heyaapi.TaskChild{Column: "waiting", Reason: "undelivered"}, "在等别的"},
		{heyaapi.TaskChild{Column: "waiting", Reason: "scheduled"}, "在等别的"},
		{heyaapi.TaskChild{Column: "done", Reason: "done"}, "做完了"},
		{heyaapi.TaskChild{Column: "closed", Reason: "closed"}, "已关闭"},
	} {
		if got := childState(c.child); got != c.want {
			t.Errorf("%+v: %q, want %q", c.child, got, c.want)
		}
	}
}

//: a child's questions go to its parent first, so it waits in 在等别的; its card still says
// 在问主任务, while other children there say the group's name.
func TestTaskBoardChildAsksParent(t *testing.T) {
	for _, c := range []struct {
		child heyaapi.TaskChild
		want  string
	}{
		{heyaapi.TaskChild{Column: "waiting", Reason: "decide"}, "在问主任务"},
		{heyaapi.TaskChild{Column: "waiting", Reason: "do"}, "在问主任务"},
		{heyaapi.TaskChild{Column: "waiting", Reason: "scheduled"}, "在等别的"},
	} {
		if got := boardLane(c.child); got != "waiting" {
			t.Errorf("%+v: lane %q, want waiting", c.child, got)
		}
		if got := boardState(c.child); got != c.want {
			t.Errorf("%+v: boardState %q, want %q", c.child, got, c.want)
		}
		if got := childState(c.child); got != c.want {
			t.Errorf("%+v: childState %q, want %q", c.child, got, c.want)
		}
	}
}

//,,: the parent's row in Needs you names the child; its
// page lists its children right over the box, each row with its state and
// plan count and opening in place to how far it got, with no way to the
// child's own page; a child opened from elsewhere shows its parent's
// page with its row open.
func TestTaskChildrenOnPage(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "waiting",
		Column: "you", ColumnReason: "card", ChildNeeds: []heyaapi.TaskChild{{ID: 909, Title: "上线验收", Reason: "card"}}}
	detail := parent
	detail.Plan = &heyaapi.TaskPlan{Done: 6, Total: 7, Steps: []heyaapi.PlanStep{{Text: "查原因", Done: true}, {Text: "上线"}}}
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "done", Reason: "done", Plan: &heyaapi.TaskChildPlan{Done: 3, Total: 3}},
		{ID: 909, Title: "上线验收", Column: "you", Reason: "card", Plan: &heyaapi.TaskChildPlan{Done: 1, Total: 4}, Machine: "example-mac-b"},
		{ID: 912, Title: "整理文档", Column: "running", Reason: "running", Step: "改 README 的安装一节"},
	}
	// The parent retells a child's end in plain words in its own conversation.
	timeline := []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "写测试那一单做完了：新加的 12 个测试都过了。上线验收还等你在下面批一条命令。"}}
	api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: detail, Timeline: timeline}, taskByID: map[int64]heyaapi.TaskDetail{
		909: {Task: heyaapi.Task{ID: 909, Title: "上线验收", Parent: 893}}, 912: {Task: heyaapi.Task{ID: 912, Title: "整理文档", Parent: 893}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1280, 900)
	tt.Frame()
	mustLabel(t, tt, "#909")
	mustLabel(t, tt, "等你审批")
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	deadline := time.Now().Add(3 * time.Second)
	// 老板,: a wide window with subtasks starts with
	// the board shut; the header button and the line over the box are the ways in.
	for tt.Frame(); !hasLabel(tt, "子任务 3 · 1 等你") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasLabel(tt, "收起子任务看板") || hasLabel(tt, "轮到你 · 1") || hasLabel(tt, "整理文档") {
		t.Fatalf("a wide window opened the board by itself: %q", tt.Texts())
	}
	mustLabel(t, tt, "子任务 3")
	mustLabel(t, tt, "打开子任务看板")
	mustClick(t, tt, "子任务 3 · 1 等你")
	tt.Frame()
	//: the board at the right, with 轮到你 first and 做完了 folded to one
	// line until opened. Cards say what runs now, how far, where and how quiet.
	for _, label := range []string{"子任务 3", "轮到你 · 1", "上线验收", "等你批", "1/4", "example-mac-b",
		"在做 · 1", "整理文档", "正在：改 README 的安装一节", "做完了 · 1"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "写测试") || hasLabel(tt, "3/3") {
		t.Fatalf("做完了 is not folded to its line at first: %q", tt.Texts())
	}
	mustClick(t, tt, "做完了 · 1")
	tt.Frame()
	for _, label := range []string{"写测试", "3/3", "做完了"} {
		mustLabel(t, tt, label)
	}
	mustLabel(t, tt, "需要你 · #893 · 5 分钟前")
	// The board is at the right of the conversation, not over the box.
	board, okBoard := tt.Find("子任务 3")
	send, okSend := tt.Find("发送")
	if !okBoard || !okSend || board.X <= send.X {
		t.Fatalf("the board is not at the right: board %v %v send %v %v\n%q", board, okBoard, send, okSend, tt.Texts())
	}
	mustClick(t, tt, "上线验收")
	tt.Frame()
	if h.a.sel != taskSel(893) {
		t.Fatalf("the click left the parent's page for %v", h.a.sel)
	}
	for _, label := range []string{"做到第 1/4 步", "在 example-mac-b 上"} {
		mustLabel(t, tt, label)
	}
	mustClick(t, tt, "整理文档")
	tt.Frame()
	mustLabel(t, tt, "改 README 的安装一节")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-children-page.png"))
	}
	// A child opened from elsewhere (a notice, Find): its parent's page, its
	// row open, and the board left shut as the owner had it.
	h.a.childOpen = map[int64]bool{}
	h.a.setTaskBoard(893, false)
	child := heyaapi.Task{ID: 912, Title: "整理文档", Status: "running", Parent: 893}
	api.mu.Lock()
	api.task = heyaapi.TaskDetail{Task: child}
	api.mu.Unlock()
	h.a.selectTask(912)
	h.a.state.OpenTask(context.Background(), 912)
	api.mu.Lock()
	api.task = heyaapi.TaskDetail{Task: detail, Timeline: timeline}
	api.mu.Unlock()
	for tt.Frame(); h.a.sel != taskSel(893) && time.Now().Before(deadline.Add(3*time.Second)); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if h.a.sel != taskSel(893) || !h.a.childOpen[912] {
		t.Fatalf("a child's own page: sel %v open %v", h.a.sel, h.a.childOpen)
	}
	if h.a.taskBoardShown(893, detail.Children) {
		t.Fatalf("opening a child from elsewhere opened the board: task %d", h.a.boardOpenTask)
	}
}

//: which task shows a card. The server names the top ancestor as the
// item's task; an older heya names only the subtask, which the list folds into
// its parent.
func TestCardOnFoldsSubtaskIntoParent(t *testing.T) {
	parent, child := int64(893), int64(909)
	tasks := []heyaapi.Task{{ID: parent}, {ID: child, Parent: parent}}
	named := appstate.Card{PendingItem: heyaapi.PendingItem{Approval: &heyaapi.Approval{Task: &child}, Task: &parent, Child: &child}}
	if got := cardOn(named, nil); got != parent {
		t.Fatalf("the item's task is %d, want %d", got, parent)
	}
	if got := cardChild(named, nil); got != child {
		t.Fatalf("the card's subtask is %d, want %d", got, child)
	}
	if got := cardOn(appstate.Card{PendingItem: heyaapi.PendingItem{Approval: &heyaapi.Approval{Task: &parent}}}, tasks); got != parent {
		t.Fatalf("a task's own card is shown by %d, want %d", got, parent)
	}
	if got := cardOn(appstate.Card{PendingItem: heyaapi.PendingItem{Approval: &heyaapi.Approval{}}}, tasks); got != 0 {
		t.Fatalf("a card of the main chat is shown by %d", got)
	}
}

//,,: a subtask's approval card opens its parent's page with
// the subtask's row open, and keeps the card chosen, ringed and scrolled to;
// the card is in the conversation under a line naming the subtask, once, and
// never under the board's card too; opening the parent's page from Needs you
// leaves the board as the owner left it. Needs you lists the card alone, not
// its parent a second time.
func TestChildCardOpensParentPage(t *testing.T) {
	parent, child := int64(893), int64(909)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5),
		DisplayState: "waiting", Column: "you", ColumnReason: "card",
		ChildNeeds: []heyaapi.TaskChild{{ID: child, Title: "上线验收", Reason: "card"}}}
	detail := row
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "done", Reason: "done", Plan: &heyaapi.TaskChildPlan{Done: 3, Total: 3}},
		{ID: child, Title: "上线验收", Column: "you", Reason: "card", Plan: &heyaapi.TaskChildPlan{Done: 4, Total: 6}, Machine: "example-mac-b"},
		{ID: 912, Title: "整理文档", Column: "running", Reason: "running", Step: "改 README 的安装一节"},
	}
	timeline := []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "写测试那一路做完了：新加的 12 个测试都过了。上线验收还等你在下面批一条命令。"}}
	card := heyaapi.PendingItem{Target: "approval", ID: "ap-child", Outlet: "app", CreatedAt: at(-2), ExpiresAt: at(30), EventID: 907,
		Approval: &heyaapi.Approval{ID: "ap-child", Tool: "Bash", Preview: "rm -rf build", ExpiresAt: at(30), Task: &child},
		Task:     &parent, Child: &child}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail, Timeline: timeline}, pending: []heyaapi.PendingItem{card}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cards := openCards(h.a.state.Snapshot())
	if len(cards) != 1 {
		t.Fatalf("open cards = %d, want 1", len(cards))
	}
	h.a.selectNew()
	h.a.setTaskBoard(parent, false)
	h.a.selectCard(cards[0])
	if h.a.sel != taskSel(parent) {
		t.Fatalf("the card opened %q, want the parent's page %q", h.a.sel, taskSel(parent))
	}
	// 老板,: the card does not open the board; it
	// stays shut as the owner left it.
	if h.a.taskBoardShown(parent, detail.Children) {
		t.Fatalf("the card opened the board: task %d", h.a.boardOpenTask)
	}
	if !h.a.childOpen[child] {
		t.Fatalf("the subtask's row is not open: %v", h.a.childOpen)
	}
	if h.a.selCard != cards[0].Key() || h.a.focusEventID != 907 || h.a.scrollCard != 907 {
		t.Fatalf("the card lost its row, ring or scroll: %q %d %d", h.a.selCard, h.a.focusEventID, h.a.scrollCard)
	}
	// Needs you: the card, not also the parent's row for the same child.
	order := h.a.askOrder(h.a.state.Snapshot())
	if !slices.Contains(order, cardSel(cards[0])) || slices.Contains(order, reportSel(parent)) {
		t.Fatalf("Needs you = %q", order)
	}
	// The parent's page keeps the card's row chosen after drawing. The card is
	// in the conversation, under a line naming the subtask, once; the board is
	// still shut.
	tt := ui.NewTester(h.a.mainView, 1280, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !(hasLabel(tt, "执行命令") && hasLabel(tt, "子任务 #909「上线验收」的审批") && hasLabel(tt, "子任务 3 · 1 等你")) && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	for _, label := range []string{"子任务 #909「上线验收」的审批", "执行命令", "rm -rf build", "子任务 3 · 1 等你"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "收起子任务看板") {
		t.Fatalf("the card opened the board: %q", tt.Texts())
	}
	if n := countLabel(tt, "rm -rf build"); n != 1 {
		t.Fatalf("the subtask's card is drawn %d times: %q", n, tt.Texts())
	}
	titleAt, okTitle := tt.Find("子任务 #909「上线验收」的审批")
	cardAt, okCard := tt.Find("rm -rf build")
	if !okTitle || !okCard || cardAt.Y <= titleAt.Y {
		t.Fatalf("the card is not under its subtask's line: line %v %v card %v %v", titleAt, okTitle, cardAt, okCard)
	}
	// The owner opens the board: its 轮到你 lane keeps the word 等你批, and the
	// card with the buttons stays in the conversation, not under the card here.
	mustClick(t, tt, "子任务 3 · 1 等你")
	tt.Frame()
	for _, label := range []string{"子任务 3", "轮到你 · 1", "上线验收", "等你批"} {
		mustLabel(t, tt, label)
	}
	if n := countLabel(tt, "rm -rf build"); n != 1 {
		t.Fatalf("the board drew the subtask's card too: %d in %q", n, tt.Texts())
	}
	if n := countLabel(tt, "批准"); n != 1 {
		t.Fatalf("the board drew the card's buttons: %d 批准 in %q", n, tt.Texts())
	}
	cardAt, okCard = tt.Find("rm -rf build")
	boardAt, okBoard := tt.Find("子任务 3")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-children-card.png"))
	}
	if !okCard || !okBoard || cardAt.X >= boardAt.X {
		t.Fatalf("the card is not in the conversation left of the board: card %v %v board %v %v", cardAt, okCard, boardAt, okBoard)
	}
	if h.a.selCard != cards[0].Key() || h.a.focusEventID != 907 || h.a.scrollCard != 907 {
		t.Fatalf("drawing the parent cleared the card: %q %d %d", h.a.selCard, h.a.focusEventID, h.a.scrollCard)
	}
}

//: a parent waiting on its subtask's card does not fold into Earlier
// tasks, as it would if only its own cards counted.
func TestTaskWaitingOnChildCardStaysShown(t *testing.T) {
	parent, child := int64(893), int64(909)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", CreatedAt: at(-60 * 48), ReportedAt: at(-60 * 30)}
	card := heyaapi.PendingItem{Target: "approval", ID: "ap-child", Outlet: "app", CreatedAt: at(-2), ExpiresAt: at(30), EventID: 907,
		Approval: &heyaapi.Approval{ID: "ap-child", Tool: "Bash", Preview: "rm -rf build", ExpiresAt: at(30), Task: &child},
		Task:     &parent, Child: &child}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: row}, pending: []heyaapi.PendingItem{card}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	s := h.a.state.Snapshot()
	shown, earlier := h.a.splitEarlierTasks(s, s.Tasks)
	if len(shown) != 1 || len(earlier) != 0 {
		t.Fatalf("a task waiting on its subtask's card: shown %d, earlier %d", len(shown), len(earlier))
	}
}

//,: every subtask's card is named over it in the conversation
// once, whether or not the page lists that subtask: its number and title when
// the page's children or the parent's Needs you row knows the title, its
// number alone otherwise. The task's own card gets no such line.
func TestSplitChildCards(t *testing.T) {
	parent, listed, unlisted := int64(893), int64(909), int64(915)
	tasks := []heyaapi.Task{
		{ID: parent, ChildNeeds: []heyaapi.TaskChild{{ID: listed, Title: "上线验收"}}},
		{ID: listed, Parent: parent},
		{ID: unlisted, Parent: parent},
	}
	card := func(child *int64) appstate.Card {
		task := &parent
		if child != nil {
			task = child
		}
		return appstate.Card{PendingItem: heyaapi.PendingItem{Approval: &heyaapi.Approval{Task: task}, Task: &parent, Child: child}}
	}
	for _, c := range []struct {
		name  string
		card  appstate.Card
		child int64
	}{
		{"its own card", card(nil), 0},
		{"a listed subtask", card(&listed), listed},
		{"an unlisted subtask", card(&unlisted), unlisted},
	} {
		if got := cardChild(c.card, tasks); got != c.child {
			t.Errorf("%s: cardChild = %d, want %d", c.name, got, c.child)
		}
	}
	if got := childCardFrom(listed, childCardTitle(nil, tasks, parent, listed)); got != "子任务 #909「上线验收」的审批" {
		t.Errorf("listed subtask line = %q", got)
	}
	if got := childCardFrom(unlisted, childCardTitle(nil, tasks, parent, unlisted)); got != "子任务 #915 的审批" {
		t.Errorf("unlisted subtask line = %q", got)
	}
	// The page's own children carry the title too, for a card the Needs you row
	// does not know (a question, say).
	children := []heyaapi.TaskChild{{ID: unlisted, Title: "对账脚本"}}
	if got := childCardFrom(unlisted, childCardTitle(children, tasks, parent, unlisted)); got != "子任务 #915「对账脚本」的审批" {
		t.Errorf("a page-listed subtask line = %q", got)
	}
	for _, c := range []struct {
		child heyaapi.TaskChild
		want  string
	}{
		{heyaapi.TaskChild{Plan: &heyaapi.TaskChildPlan{Done: 4, Total: 6}}, "4/6"},
		{heyaapi.TaskChild{Plan: &heyaapi.TaskChildPlan{}}, ""},
		{heyaapi.TaskChild{}, ""},
	} {
		if got := childProgress(c.child); got != c.want {
			t.Errorf("progress of %+v = %q, want %q", c.child, got, c.want)
		}
	}
}

//: a task with no subtasks draws no list.
func TestNoChildrenNoList(t *testing.T) {
	task := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	timeline := []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "都做完了。"}}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: timeline}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	tt := h.main(t)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "都做完了。") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	mustLabel(t, tt, "都做完了。")
	if hasLabel(tt, "打开子任务看板") || hasLabel(tt, "收起子任务看板") || hasLabel(tt, "子任务 0") {
		t.Fatalf("a task without subtasks draws the board or its line: %q", tt.Texts())
	}
}

// 「如果想要看子任务的详情可以怎么看」: an open row lists the child's plan
// step by step and its latest report, a long one folded until opened; 看全部记录
// shows the child's whole conversation in a layer over the parent's page, with
// a box to speak to the child, and 关闭记录 leaves the parent's page as it was.
func TestChildRowShowsStepsReportAndRecord(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	detail := parent
	detail.Children = []heyaapi.TaskChild{{ID: 909, Title: "上线验收", Column: "running", Reason: "running", Plan: &heyaapi.TaskChildPlan{Done: 1, Total: 3}, Machine: "example-mac-b"}}
	long := "第一段：已经把新版换到两台电脑上。" + strings.Repeat("核对日志里没有报错。", 40) + "结尾：等重启。"
	child := heyaapi.TaskDetail{
		Task: heyaapi.Task{ID: 909, Title: "上线验收", Status: "running", Parent: 893, Plan: &heyaapi.TaskPlan{Done: 1, Total: 3,
			Steps: []heyaapi.PlanStep{{Text: "换新版", Done: true}, {Text: "重启后台"}, {Text: "核对日志"}}}},
		Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "owner", At: at(-20), Text: "把新版换上去再核对一遍。"},
			{Kind: "report", At: at(-15), Text: "先换了本机这台。"},
			{Kind: "report", At: at(-6), Text: long},
		}}
	api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: detail, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "主任务的回报。"}}},
		taskByID: map[int64]heyaapi.TaskDetail{909: child}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	tt := ui.NewTester(h.a.mainView, 1280, 1200)
	wait := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for tt.Frame(); !ok() && time.Now().Before(deadline); tt.Frame() {
			time.Sleep(20 * time.Millisecond)
		}
		if !ok() {
			t.Fatalf("%s: %q", what, tt.Texts())
		}
	}
	//: the board starts shut; the owner opens it to read the card.
	wait("the way to the board", func() bool { return hasLabel(tt, "打开子任务看板") })
	mustClick(t, tt, "打开子任务看板")
	wait("the list", func() bool { return hasLabel(tt, "上线验收") })
	mustClick(t, tt, "上线验收")
	wait("the child's steps", func() bool { return hasLabel(tt, "重启后台") })
	for _, label := range []string{"换新版", "重启后台", "核对日志", "在 example-mac-b 上", "最新回报", "展开", "看全部记录"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "做到第 1/3 步") {
		t.Fatalf("the steps and the count line say the same twice: %q", tt.Texts())
	}
	all := strings.Join(tt.Texts(), "\n")
	if !strings.Contains(all, "第一段：已经把新版换到两台电脑上。") || strings.Contains(all, "结尾：等重启。") || strings.Contains(all, "先换了本机这台。") {
		t.Fatalf("the latest report, folded to its start: %q", tt.Texts())
	}
	mustClick(t, tt, "展开")
	tt.Frame()
	if all = strings.Join(tt.Texts(), "\n"); !strings.Contains(all, "结尾：等重启。") || !hasLabel(tt, "收起") {
		t.Fatalf("the report opened whole: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		mustClick(t, tt, "收起")
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, "task-child-open.png"))
		cloudShot(t, tt, "task-child-open")
	}
	// The whole record: a layer over the parent's page with the child's
	// conversation and nothing to send; the page under it stays as it was.
	mustClick(t, tt, "看全部记录")
	wait("the child's record", func() bool { return hasLabel(tt, "子任务「#909 上线验收」的全部记录") })
	all = strings.Join(tt.Texts(), "\n")
	for _, words := range []string{"把新版换上去再核对一遍。", "先换了本机这台。", "进行中 · 在这里说的话直接发给它，主任务会知道", "关闭记录", "主任务的回报。"} {
		if !strings.Contains(all, words) {
			t.Errorf("the record over the page lacks %q: %q", words, tt.Texts())
		}
	}
	//: the layer has a box of its own, and what
	// is said there goes to the child, not to the parent under it.
	if n := countLabel(tt, "添加文件"); n != 2 {
		t.Fatalf("the parent's box and the child's: %d boxes in %q", n, tt.Texts())
	}
	h.a.sendTaskMessage(909, "先别重启，等我看过", nil, nil, "action")
	sentCalls := func() []messageCall {
		api.mu.Lock()
		defer api.mu.Unlock()
		return append([]messageCall(nil), api.sendCalls...)
	}
	wait("the words sent", func() bool { return len(sentCalls()) > 0 })
	calls := sentCalls()
	if len(calls) != 1 || !strings.HasPrefix(calls[0].ID, "task-909:") || calls[0].Text != "先别重启，等我看过" {
		t.Fatalf("said to the child: %+v", calls)
	}
	if h.a.sel != taskSel(893) {
		t.Fatalf("the record left the parent's page for %v", h.a.sel)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-child-record.png"))
	}
	mustClick(t, tt, "关闭记录")
	wait("the layer shut", func() bool {
		return !hasLabel(tt, "子任务「#909 上线验收」的全部记录") && hasLabel(tt, "主任务的回报。")
	})
	if !h.a.childOpen[909] || !hasLabel(tt, "看全部记录") {
		t.Fatalf("shutting the record changed the page under it: %q", tt.Texts())
	}
}

//,,: the board starts shut in a wide window too;
// the header button or the one line over the box opens it; 收起子任务看板 shuts it
// again and leaves both ways back; nothing is kept, so a restart starts shut;
// a narrow window looks the same shut, and the line still opens it.
func TestTaskBoardShutsAndOpensNarrow(t *testing.T) {
	parent, child := int64(893), int64(909)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	detail := row
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "running", Reason: "running"},
		{ID: child, Title: "上线验收", Column: "you", Reason: "card"},
		{ID: 912, Title: "整理文档", Column: "done", Reason: "done"},
	}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "主任务的回报。"}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(parent)
	h.a.state.OpenTask(context.Background(), parent)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "子任务 3 · 1 等你") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasLabel(tt, "收起子任务看板") || hasLabel(tt, "整理文档") {
		t.Fatalf("a wide window opened the board by itself: %q", tt.Texts())
	}
	mustLabel(t, tt, "子任务 3 · 1 等你")
	mustLabel(t, tt, "子任务 3")
	mustLabel(t, tt, "打开子任务看板")
	// The header button opens it, and 收起 shuts it again.
	mustClick(t, tt, "子任务 3 · 1 等你")
	tt.Frame()
	mustLabel(t, tt, "收起子任务看板")
	mustClick(t, tt, "收起子任务看板")
	tt.Frame()
	if hasLabel(tt, "收起子任务看板") || hasLabel(tt, "整理文档") {
		t.Fatalf("the board did not shut: %q", tt.Texts())
	}
	mustLabel(t, tt, "子任务 3 · 1 等你")
	mustLabel(t, tt, "子任务 3")
	mustLabel(t, tt, "打开子任务看板")
	// The line over the box opens it too.
	mustClick(t, tt, "打开子任务看板")
	tt.Frame()
	mustLabel(t, tt, "收起子任务看板")
	// Shut again. 老板: the owner's choice is never written,
	// so a restart starts with the board shut for every task.
	mustClick(t, tt, "收起子任务看板")
	tt.Frame()
	again := newTestApp(t, &testAPI{}, true)
	again.a.taskPageFile = h.a.taskPageFile
	again.a.loadTaskPage()
	if again.a.boardOpenTask != 0 {
		t.Fatalf("a restart kept an open board: task %d", again.a.boardOpenTask)
	}
	// A narrow window starts shut, with the same two ways back.
	narrow := newTestApp(t, api, true)
	narrow.waitReady(t)
	narrow.a.selectTask(parent)
	narrow.a.state.OpenTask(context.Background(), parent)
	ttn := ui.NewTester(narrow.a.mainView, 1000, 900)
	for ttn.Frame(); !hasLabel(ttn, "子任务 3 · 1 等你") && time.Now().Before(deadline.Add(3*time.Second)); ttn.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasLabel(ttn, "收起子任务看板") {
		t.Fatalf("a narrow window opens the board by itself: %q", ttn.Texts())
	}
	mustLabel(t, ttn, "子任务 3 · 1 等你")
	mustLabel(t, ttn, "打开子任务看板")
	mustClick(t, ttn, "打开子任务看板")
	ttn.Frame()
	mustLabel(t, ttn, "收起子任务看板")
}

//: opening A's board and then
// switching to B and back shuts A again. The open task is memory only and
// belongs to the one task on screen; drawing another task forgets it.
func TestTaskBoardOpenShutOnTaskSwitch(t *testing.T) {
	taskA, taskB := int64(1014), int64(1060)
	rowA := heyaapi.Task{ID: taskA, Title: "甲任务", Status: "idle", DisplayState: "waiting"}
	rowB := heyaapi.Task{ID: taskB, Title: "乙任务", Status: "idle", DisplayState: "waiting"}
	detailA, detailB := rowA, rowB
	detailA.Children = []heyaapi.TaskChild{{ID: 2001, Title: "甲的子任务", Column: "you", Reason: "card"}}
	detailB.Children = []heyaapi.TaskChild{{ID: 2002, Title: "乙的子任务", Column: "you", Reason: "card"}}
	api := &testAPI{
		tasks:    []heyaapi.Task{rowA, rowB},
		task:     heyaapi.TaskDetail{Task: detailA},
		taskByID: map[int64]heyaapi.TaskDetail{taskA: {Task: detailA}, taskB: {Task: detailB}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1280, 900)
	deadline := time.Now().Add(3 * time.Second)
	waitButton := func() {
		for tt.Frame(); !hasLabel(tt, "子任务 1 · 1 等你") && time.Now().Before(deadline); tt.Frame() {
			time.Sleep(20 * time.Millisecond)
		}
		mustLabel(t, tt, "子任务 1 · 1 等你")
	}

	// Open A's board from its header button.
	h.a.selectTask(taskA)
	h.a.state.OpenTask(context.Background(), taskA)
	waitButton()
	mustClick(t, tt, "子任务 1 · 1 等你")
	tt.Frame()
	if !h.a.taskBoardShown(taskA, detailA.Children) {
		t.Fatalf("A's board did not open: %q", tt.Texts())
	}
	mustLabel(t, tt, "甲的子任务")

	// Switch to B: its board starts shut.
	h.a.selectTask(taskB)
	h.a.state.OpenTask(context.Background(), taskB)
	waitButton()
	if h.a.taskBoardShown(taskB, detailB.Children) {
		t.Fatalf("B's board opened by itself: %q", tt.Texts())
	}

	// Back to A: its board is shut again, not remembered across the switch.
	h.a.selectTask(taskA)
	h.a.state.OpenTask(context.Background(), taskA)
	waitButton()
	if h.a.taskBoardShown(taskA, detailA.Children) {
		t.Fatalf("A's board was kept after switching away and back: %q", tt.Texts())
	}
}

// 老板: an old task-page.json that still carries
// boardOpenByOwner opens nothing — that key is no longer read.
func TestTaskBoardIgnoresOldBoardOpenByOwner(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	old := `{"headerFolded":true,"boardOpenByOwner":{"893":true,"1060":true,"949":true}}` + "\n"
	if err := os.WriteFile(h.a.taskPageFile, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.loadTaskPage()
	children := []heyaapi.TaskChild{{ID: 909, Title: "子任务", Column: "you", Reason: "card"}}
	for _, id := range []int64{893, 1060, 949} {
		if h.a.taskBoardShown(id, children) {
			t.Fatalf("task %d came in open from an old boardOpenByOwner", id)
		}
	}
	if h.a.boardOpenTask != 0 {
		t.Fatalf("loading an old file left an open board: task %d", h.a.boardOpenTask)
	}
}

// 老板: opening a board writes no task-page.json, and saving
// one drops any old boardOpenByOwner / boardOpen key.
func TestTaskPageSaveDropsBoardOpenByOwner(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.a.setTaskBoard(893, true) // must not write a file on its own
	if _, err := os.Stat(h.a.taskPageFile); !os.IsNotExist(err) {
		t.Fatalf("opening a board wrote task-page.json: %v", err)
	}
	old := `{"headerFolded":true,"boardOpenByOwner":{"893":true}}` + "\n"
	if err := os.WriteFile(h.a.taskPageFile, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.loadTaskPage()
	h.a.saveTaskPage()
	data, err := os.ReadFile(h.a.taskPageFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "boardOpenByOwner") || strings.Contains(string(data), "boardOpen") {
		t.Fatalf("saved task-page.json still has board state: %s", data)
	}
}

//,: a subtask's card that arrives while the board is shut
// stays in the conversation and leaves the board shut; nothing writes the
// owner's board choice.
func TestTaskBoardNewChildCardKeepsShut(t *testing.T) {
	parent, child := int64(893), int64(909)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5),
		DisplayState: "waiting", Column: "you", ColumnReason: "card",
		ChildNeeds: []heyaapi.TaskChild{{ID: child, Title: "上线验收", Reason: "card"}}}
	detail := row
	detail.Children = []heyaapi.TaskChild{{ID: child, Title: "上线验收", Column: "running", Reason: "running"}}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail,
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "主任务的回报。"}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(parent)
	h.a.state.OpenTask(context.Background(), parent)
	tt := ui.NewTester(h.a.mainView, 1280, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "子任务 1") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasLabel(tt, "收起子任务看板") {
		t.Fatalf("the board opened by itself: %q", tt.Texts())
	}
	// The card arrives while the board is shut.
	later := heyaapi.PendingItem{Target: "approval", ID: "ap-later", Outlet: "app", CreatedAt: at(-1), ExpiresAt: at(30), EventID: 908,
		Approval: &heyaapi.Approval{ID: "ap-later", Tool: "Bash", Preview: "rm -rf build", ExpiresAt: at(30), Task: &child},
		Task:     &parent, Child: &child}
	api.mu.Lock()
	api.pending = append(api.pending, later)
	api.mu.Unlock()
	h.a.state.RefreshPending(context.Background())
	deadline = time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "子任务 #909「上线验收」的审批") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasLabel(tt, "收起子任务看板") {
		t.Fatalf("a new card opened the board by itself: %q", tt.Texts())
	}
	mustLabel(t, tt, "子任务 #909「上线验收」的审批")
	mustLabel(t, tt, "rm -rf build")
	if h.a.boardOpenTask != 0 {
		t.Fatalf("a new card opened a board: task %d", h.a.boardOpenTask)
	}
}

//  review: the header's way back says only 子任务 N when none of them
// waits on the owner; a child opened from elsewhere in 做完了 unfolds that
// group.
func TestTaskBoardHeaderCountAndDoneChild(t *testing.T) {
	parent := int64(893)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	detail := row
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "done", Reason: "done"},
		{ID: 912, Title: "整理文档", Column: "running", Reason: "running"},
	}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-5), Text: "主任务的回报。"}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(parent)
	h.a.state.OpenTask(context.Background(), parent)
	tt := ui.NewTester(h.a.mainView, 1000, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "子任务 2") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	//: the board starts shut; its way back says only 子任务 N when no
	// child waits on the owner.
	if hasLabel(tt, "子任务 2 · 0 等你") {
		t.Fatalf("a header count with no asks: %q", tt.Texts())
	}
	mustLabel(t, tt, "子任务 2")
	mustClick(t, tt, "打开子任务看板")
	for tt.Frame(); !hasLabel(tt, "整理文档") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	mustLabel(t, tt, "子任务 2")
	// A finished child opened from elsewhere: 做完了 unfolds for when the owner
	// opens the board (which the child does not do by itself).
	h.a.boardFocusChild[parent] = 905
	h.a.setTaskBoard(parent, false)
	h.a.revealChildBoard(parent, detail.Children)
	if !h.a.taskBoardDone[parent] {
		t.Fatalf("做完了 did not unfold for the child: %v", h.a.taskBoardDone)
	}
}

//: a card in 在做 says how long it has not moved, gray from 15 minutes
// and in the accent from 30, in whole hours once it is an hour; 在等别的 says
// none, nor does a card in 轮到你 or 做完了, and a child from an
// older heya without the time says nothing.
func TestTaskBoardQuietAges(t *testing.T) {
	for _, c := range []struct {
		child  heyaapi.TaskChild
		want   string
		stuck  bool
		reason string
	}{
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-18 * time.Minute).UnixMilli()}, "18 分钟没动静", false, "running, 18 minutes"},
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-20 * time.Minute).UnixMilli()}, "20 分钟没动静", false, "nothing running, 20 minutes"},
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-32 * time.Minute).UnixMilli()}, "◷ 卡住 32 分钟", true, "running, 32 minutes"},
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-2 * time.Hour).UnixMilli()}, "◷ 卡住 2 小时", true, "running, 2 hours"},
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-75 * time.Minute).UnixMilli()}, "◷ 卡住 1 小时", true, "running, 75 minutes"},
		{heyaapi.TaskChild{Column: "waiting", LastActionAt: testNow.Add(-32 * time.Minute).UnixMilli()}, "", false, "在等别的 says no quiet"},
		{heyaapi.TaskChild{Column: "running", LastActionAt: testNow.Add(-9 * time.Minute).UnixMilli()}, "", false, "before 15 minutes"},
		{heyaapi.TaskChild{Column: "running"}, "", false, "an older heya has no time"},
		{heyaapi.TaskChild{Column: "running", Reason: "running", LastActionAt: testNow.Add(-40 * time.Minute).UnixMilli()}, "", false, "a turn under way is not quiet"},
		{heyaapi.TaskChild{Column: "running", Reason: "background", LastActionAt: testNow.Add(-40 * time.Minute).UnixMilli(),
			Background: []heyaapi.TaskBackground{{Kind: "command", Label: "codex 复审", StartedAt: testNow.Add(-3 * time.Minute).UnixMilli()}}}, "", false, "background says what runs, not quiet"},
		{heyaapi.TaskChild{Column: "you", Reason: "card", LastActionAt: testNow.Add(-40 * time.Minute).UnixMilli()}, "", false, "not a working card"},
		{heyaapi.TaskChild{Column: "done", LastActionAt: testNow.Add(-40 * time.Minute).UnixMilli()}, "", false, "a finished card"},
	} {
		text, stuck := boardQuiet(c.child, testNow)
		if text != c.want || stuck != c.stuck {
			t.Errorf("%s: %q stuck=%v, want %q stuck=%v", c.reason, text, stuck, c.want, c.stuck)
		}
	}
}

//,: a card in 在做 with background work says what runs
// and for how long, not that it has not moved; only cards with nothing running
// age. The server sends what a child left running (services out).
func TestTaskBoardBackground(t *testing.T) {
	cases := []struct {
		child heyaapi.TaskChild
		want  string
	}{
		{heyaapi.TaskChild{Column: "running", Reason: "background", Background: []heyaapi.TaskBackground{
			{Kind: "agent", Label: "codex 复审", StartedAt: testNow.Add(-3 * time.Minute).UnixMilli()}}}, "后台在跑：codex 复审 · 3 分钟"},
		{heyaapi.TaskChild{Column: "running", Reason: "background", Background: []heyaapi.TaskBackground{
			{Kind: "command", Label: "xcodebuild", StartedAt: testNow.Add(-75 * time.Minute).UnixMilli()}}}, "后台在跑：xcodebuild · 1 小时 15 分"},
		{heyaapi.TaskChild{Column: "running", Reason: "running", Background: []heyaapi.TaskBackground{
			{Kind: "agent", Label: "codex 复审", StartedAt: testNow.Add(-3 * time.Minute).UnixMilli()}}}, "后台在跑：codex 复审 · 3 分钟"},
		{heyaapi.TaskChild{Column: "waiting", Reason: "scheduled", Background: []heyaapi.TaskBackground{
			{Kind: "agent", Label: "codex 复审", StartedAt: testNow.Add(-3 * time.Minute).UnixMilli()}}}, ""},
		{heyaapi.TaskChild{Column: "running", Reason: "background"}, ""},
		{heyaapi.TaskChild{Column: "done", Reason: "background", Background: []heyaapi.TaskBackground{
			{Kind: "agent", Label: "codex 复审", StartedAt: testNow.Add(-3 * time.Minute).UnixMilli()}}}, ""},
	}
	for _, c := range cases {
		if got := boardBackground(c.child, testNow); got != c.want {
			t.Errorf("%+v: %q, want %q", c.child, got, c.want)
		}
	}
}

//: a parent's row in the left column ends with its children's bar and
// 做完/总数; a task without children has neither.
func TestTaskBoardRowCounts(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done",
		ChildCounts: &heyaapi.TaskChildCounts{You: 1, Running: 1, Waiting: 1, Done: 1, Total: 4}}
	other := heyaapi.Task{ID: 901, Title: "整理周报", Status: "idle", Dir: "heya", CreatedAt: at(-40), ReportedAt: at(-12), DisplayState: "done"}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{parent, other}}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustLabel(t, tt, "子任务 1/4")
	if countLabel(tt, "子任务 0/0") != 0 || countLabel(tt, "子任务 0/4") != 0 {
		t.Fatalf("a row without children got a count: %q", tt.Texts())
	}
}

// 老板  真机：「在弹层里滚动时，下面的任务页跟着动了」. Scrolling over the
// child's record moves the record only, at its top and its end too.
func TestChildRecordScrollStaysInTheLayer(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	detail := parent
	detail.Children = []heyaapi.TaskChild{{ID: 909, Title: "上线验收", Column: "running", Reason: "running"}}
	var page, record []heyaapi.TaskTimelineEntry
	for i := range 40 {
		page = append(page, heyaapi.TaskTimelineEntry{Kind: "report", At: at(-100 + i), Text: fmt.Sprintf("主任务第 %d 条回报。", i)})
		record = append(record, heyaapi.TaskTimelineEntry{Kind: "report", At: at(-100 + i), Text: fmt.Sprintf("子任务第 %d 条回报。", i)})
	}
	api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: detail, Timeline: page},
		taskByID: map[int64]heyaapi.TaskDetail{909: {Task: heyaapi.Task{ID: 909, Title: "上线验收", Status: "idle", Parent: 893}, Timeline: record}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	tt := h.main(t)
	wait := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for tt.Frame(); !ok() && time.Now().Before(deadline); tt.Frame() {
			time.Sleep(20 * time.Millisecond)
		}
		if !ok() {
			t.Fatalf("%s: %q", what, tt.Texts())
		}
	}
	//: the board starts shut; the owner opens it to read the card.
	wait("the way to the board", func() bool { return hasLabel(tt, "打开子任务看板") })
	mustClick(t, tt, "打开子任务看板")
	wait("the list", func() bool { return hasLabel(tt, "上线验收") })
	mustClick(t, tt, "上线验收")
	wait("the open row", func() bool { return hasLabel(tt, "看全部记录") })
	// The page is read partway up when the layer opens: that is the place it keeps.
	last, _ := tt.Find("主任务第 39 条回报。")
	for range 6 {
		tt.Scroll(last.X+40, last.Y-200, 0, -200)
		tt.Frame()
	}
	if hasLabel(tt, "主任务第 39 条回报。") {
		t.Fatalf("the page did not scroll up: %q", tt.Texts())
	}
	mustClick(t, tt, "看全部记录")
	wait("the record", func() bool { return hasLabel(tt, "关闭记录") && hasLabel(tt, "子任务第 39 条回报。") })
	under := func() string {
		var at []string
		for i := range 40 {
			if e, ok := tt.Find(fmt.Sprintf("主任务第 %d 条回报。", i)); ok {
				at = append(at, fmt.Sprintf("%d@%.0f", i, e.Y))
			}
		}
		return strings.Join(at, " ")
	}
	before := under()
	if before == "" {
		t.Fatalf("the page under the layer shows none of its reports: %q", tt.Texts())
	}
	title, _ := tt.Find("关闭记录")
	box, _ := tt.Find("添加文件")
	// Over the record, over the layer's head, over its box and over the dimmed
	// page beside it; up past the top and down past the end, by touchpad and by wheel.
	spots := map[string][2]float32{"record": {title.X - 200, title.Y + 200}, "head": {title.X - 200, title.Y + 4}, "box": {box.X + 200, box.Y - 30}, "scrim": {title.X + title.W + 60, title.Y + 200}}
	for name, spot := range spots {
		x, y := spot[0], spot[1]
		for _, dy := range []float32{-300, 300} {
			for range 60 {
				tt.Scroll(x, y, 0, dy)
				tt.Frame()
			}
			if now := under(); now != before {
				t.Fatalf("scrolling %v over the layer's %s moved the page under it:\n before %s\n now    %s", dy, name, before, now)
			}
			for range 4 {
				tt.Wheel(x, y, 0, dy)
				tt.Advance(400 * time.Millisecond)
				tt.Frame()
			}
			if now := under(); now != before {
				t.Fatalf("a wheel %v over the layer's %s moved the page under it:\n before %s\n now    %s", dy, name, before, now)
			}
		}
	}
	if !hasLabel(tt, "关闭记录") {
		t.Fatalf("the layer went while scrolling: %q", tt.Texts())
	}
	// Words said in the layer take the record to its end, not the page under it;
	// nor does a report arriving on the page while the layer is over it.
	h.a.sendTaskMessage(909, "先别重启", nil, nil, "action")
	api.mu.Lock()
	api.task.Timeline = append(api.task.Timeline, heyaapi.TaskTimelineEntry{Kind: "report", At: at(0), Text: "主任务新来的回报。"})
	api.mu.Unlock()
	h.a.state.RefreshTask(context.Background(), 893)
	for range 30 {
		tt.Advance(100 * time.Millisecond)
		tt.Frame()
	}
	if now := under(); now != before {
		t.Fatalf("speaking in the layer moved the page under it:\n before %s\n now    %s", before, now)
	}
}

func TestPromotedClosedTaskRowAt(t *testing.T) {
	for _, column := range []string{"you", "running", "closed", ""} {
		closed := at(-30)
		task := heyaapi.Task{ID: 1, Status: "closed", Column: column, ClosedAt: &closed, ReportedAt: at(-5)}
		want := taskLastAt(task)
		if column == "closed" || column == "" {
			want = taskClosedAt(task)
		}
		if got := taskRowAt(task); got != want {
			t.Errorf("column %q: got %d want %d", column, got, want)
		}
	}
}

func TestChildNeedOwnerQuestions(t *testing.T) {
	if got := childState(heyaapi.TaskChild{Reason: "decide"}); got != "在问主任务" {
		t.Errorf("legacy decide: %s", got)
	}
	if got := childState(heyaapi.TaskChild{Reason: "reopened"}); got != "做完了" {
		t.Errorf("legacy reopened: %s", got)
	}
	for reason, want := range map[string]string{"decide": "要你定", "do": "要你做", "reopened": "重新打开了"} {
		child := heyaapi.TaskChild{ID: 1, Column: "you", Reason: reason}
		if got := childNeedPill(heyaapi.Task{ChildNeeds: []heyaapi.TaskChild{child}}); got != want {
			t.Errorf("%s: %s, want %s", reason, got, want)
		}
		if got := boardState(child); got != want {
			t.Errorf("board %s: %s", reason, got)
		}
		if got := childNeedTip(heyaapi.Task{ChildNeeds: []heyaapi.TaskChild{child}}); !strings.HasSuffix(got, want) {
			t.Errorf("tip %s: %s", reason, got)
		}
	}
}
