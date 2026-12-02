package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// fourOrders is the  fixture: four work orders, three accepted and one
// failed, with short states, seat labels and a review on the first one.
func fourOrders() heyaapi.Task {
	var task heyaapi.Task
	raw := `{"id":998,"orders":[
		{"id":9,"version":2,"doing":"修复排序。补回归","risk":"medium","seat":"DeepSeek Flash","status":"pass","review":"pass","body":"## 验收命令和证据\n跑一遍测试，检查边界"},
		{"id":10,"version":1,"doing":"整理文档","risk":"low","seat":"Claude Sonnet","status":"pass","body":"正文二"},
		{"id":11,"version":1,"doing":"改样式：只动按钮","risk":"low","status":"pass","body":"正文三"},
		{"id":12,"version":3,"doing":"补错误分支","risk":"high","seat":"DeepSeek Flash","status":"fail","body":"正文四"}
	]}`
	if err := json.Unmarshal([]byte(raw), &task); err != nil {
		panic(err)
	}
	return task
}

func TestTaskOrdersDecodeAndFold(t *testing.T) {
	var task heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":949,"orders":[{"id":1,"version":2,"doing":"排序修复","risk":"high","seat":"DeepSeek Flash","status":"pass","review":"pass","body":"## 验收\n检查边界","runs":[{"id":1,"version":2,"seat":"reviewer","result":"pass","review":1,"artifactVersion":"abcdef012345"}]}],"handsoff":[{"at":1,"reason":"unknown","detail":"不显示的内部判断"}]}`), &task); err != nil {
		t.Fatal(err)
	}
	if len(task.Orders) != 1 || task.Orders[0].Version != 2 || task.Orders[0].Seat != "DeepSeek Flash" {
		t.Fatalf("orders: %+v", task.Orders)
	}
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { a.taskOrdersView(c, task) }) }, 700, 500)
	tt.Frame()
	summary := orderSummary(task.Orders)
	if !hasText(tt, summary) {
		t.Fatalf("folded summary missing: %q", summary)
	}
	if hasText(tt, "检查边界") || hasText(tt, "#1") {
		t.Fatal("work order must start folded to one summary line")
	}
	// unknown is an internal judgement: never shown, folded or unfolded.
	if hasText(tt, "不显示的内部判断") {
		t.Fatal("unknown handsoff reason must not be shown")
	}
	if err := tt.Click(summary); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	line := orderLine(task.Orders[0])
	if !hasText(tt, line) {
		t.Fatalf("order row missing after unfold: %q", line)
	}
	if hasText(tt, "检查边界") {
		t.Fatal("order body must stay hidden until its row is opened")
	}
	if hasText(tt, "不显示的内部判断") {
		t.Fatal("unknown handsoff reason must not be shown when unfolded")
	}
	if err := tt.Click(line); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !hasText(tt, "检查边界") {
		t.Fatal("order body did not open")
	}
	if !hasText(tt, orderRunLine(task.Orders[0].Runs[0])) {
		t.Fatal("artifact version did not show below the order body")
	}
	// Markdown: the heading is text, not a literal ## mark.
	if hasText(tt, "## 验收") || !hasText(tt, "验收") {
		t.Fatal("body must render Markdown headings, not raw # marks")
	}
	if err := tt.Click(line); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if hasText(tt, "检查边界") {
		t.Fatal("order body did not fold again")
	}
}

// TestHandsoffSwitchOffHidden: 「主导不动手已关闭」is the default state and
// takes no line; 「已打开」 and self-declared reasons still show.
func TestHandsoffSwitchOffHidden(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
		show bool
	}{
		{`{"id":1295,"handsoff":[{"at":1,"reason":"switch-on"},{"at":2,"reason":"switch-off"}]}`, "主导不动手已关闭", false},
		{`{"id":1295,"handsoff":[{"at":1,"reason":"switch-off"},{"at":2,"reason":"switch-on"}]}`, "主导不动手已打开", true},
	} {
		var task heyaapi.Task
		if err := json.Unmarshal([]byte(tc.raw), &task); err != nil {
			t.Fatal(err)
		}
		a := &App{}
		tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { a.taskOrdersView(c, task) }) }, 700, 300)
		tt.Frame()
		if hasText(tt, tc.want) != tc.show {
			t.Fatalf("%q shown=%v, want %v", tc.want, !tc.show, tc.show)
		}
	}
}

func TestTaskOrdersSummaryAndFold(t *testing.T) {
	task := fourOrders()
	summary := orderSummary(task.Orders)
	if summary != "工作单 4 张 · 3 张验收过 · 1 张没过" {
		t.Fatalf("summary: %q", summary)
	}
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { a.taskOrdersView(c, task) }) }, 700, 500)
	tt.Frame()
	if !hasText(tt, summary) {
		t.Fatal("collapsed state must be the one summary line")
	}
	if hasText(tt, "#9") || hasText(tt, "#12") {
		t.Fatal("no per-order rows in the collapsed state")
	}
	if err := tt.Click(summary); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	for _, want := range []string{orderLine(task.Orders[0]), orderLine(task.Orders[3])} {
		if !hasText(tt, want) {
			t.Fatalf("unfolded row missing: %q", want)
		}
	}
	if hasText(tt, "正文一") || hasText(tt, "正文四") {
		t.Fatal("bodies must stay folded when only the list is unfolded")
	}
}

// TestTaskOrderScreenshots writes the two offline PNGs the work order asks
// for: folded summary and unfolded four-order list. Paths are printed so the
// evidence can be collected from the test log. Only runs with HEYA_SHOT=<dir>.
func TestTaskOrderScreenshots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("set HEYA_SHOT=<dir> to write the screenshots")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	task := fourOrders()
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { a.taskOrdersView(c, task) }) }, 720, 520)
	tt.Frame()
	folded := filepath.Join(dir, "task-orders-folded.png")
	saveShot(t, tt, folded)
	if err := tt.Click(orderSummary(task.Orders)); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	unfolded := filepath.Join(dir, "task-orders-unfolded.png")
	saveShot(t, tt, unfolded)
	t.Logf("task-orders screenshots: %s , %s", folded, unfolded)
}

func TestOrderRunScreenshots(t *testing.T) {
	task := fourOrders()
	order := task.Orders[0]
	start, end, duration := int64(1796190000000), int64(1796190029000), int64(29000)
	done := heyaapi.OrderRunView{ID: 27, Seat: "Claude Sonnet", StartedAt: &start, EndedAt: &end, DurationMS: &duration, Status: "succeeded"}
	active := heyaapi.OrderRunView{ID: 28, Seat: "Codex", StartedAt: &start, DurationMS: &duration, Status: "running"}
	peer := heyaapi.OrderRunView{ID: 29, Seat: "Claude Opus", Status: "unknown", Notice: "peer"}
	missing := heyaapi.OrderRunView{ID: 30, Seat: "Codex", Status: "unknown", Notice: "missing"}
	panel := &orderRunPanel{data: &heyaapi.OrderRunRecords{Runs: []heyaapi.OrderRunView{done, active, {ID: 31, Seat: "Claude Sonnet", StartedAt: &start, DurationMS: &duration, Status: "running"}, peer, missing}}}
	a := &App{orderRunRecords: map[[2]int64]*orderRunPanel{{task.ID, order.ID}: panel}}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Padding(16).Children(func() { a.taskOrdersView(c, task) }) }, 840, 650)
	tt.Frame()
	if err := tt.Click(orderSummary(task.Orders)); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click(orderLine(order)); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	for _, want := range []string{"› " + orderRunViewLine(done), "› " + orderRunViewLine(active), orderRunNotice("peer"), orderRunNotice("missing")} {
		if !hasText(tt, want) {
			t.Fatalf("运行列表缺少 %q", want)
		}
	}
	dir := os.Getenv("HEYA_SHOT")
	if dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "order-run-list.png"))
	}
	if err := tt.Click(orderRunViewLine(done)); err != nil {
		t.Fatal(err)
	}
	panel.loaded = done.ID
	panel.data.Timeline = &heyaapi.OrderRunTimeline{Source: "transcript", Entries: []heyaapi.OrderRunEntry{
		{At: &start, Kind: "reply", Text: "我先检查工作单结果和排序。"},
		{At: &end, Kind: "command", Text: "npm test -- test/task-orders.test.ts"},
	}}
	tt.Frame()
	if !hasText(tt, "我先检查工作单结果和排序。") || !hasText(tt, "npm test -- test/task-orders.test.ts") {
		t.Fatal("运行时间线未展开")
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "order-run-timeline.png"))
	}
}
