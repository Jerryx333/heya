package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func activityDispatch() heyaapi.Dispatch {
	return heyaapi.Dispatch{Owner: heyaapi.DispatchOwner{Kind: "task", Task: 909}, State: "running", Seat: "private-worker", Repo: "private-repo", StartedAt: at(-12), Activity: &heyaapi.DispatchActivity{LastAt: at(-1), Steps: []heyaapi.DispatchActivityStep{
		{Text: "读 guard.ts", At: at(-1)}, {Text: "核对入口", At: at(-2)}, {Text: "读取测试", At: at(-3)}, {Text: "检查类型", At: at(-4)}, {Text: "开始检查", At: at(-5)},
	}}}
}

func TestDispatchActivityLine(t *testing.T) {
	for _, tc := range []struct {
		name        string
		activity    bool
		start, last int
		alongside   bool
		want        string
		quiet       bool
	}{
		{"active", true, -12, -1, false, "正在：读 guard.ts · 已跑 12 分钟", false},
		{"old server", false, -12, 0, false, "已跑 12 分钟", false},
		{"just started", false, 0, 0, false, "刚开始", false},
		{"hours", false, -125, 0, false, "已跑 2 小时", false},
		{"before quiet", true, -12, -4, false, "正在：读 guard.ts · 已跑 12 分钟", false},
		{"quiet boundary", true, -12, -5, false, "正在：读 guard.ts · 5 分钟没动静", true},
		{"quiet", true, -12, -8, false, "正在：读 guard.ts · 8 分钟没动静", true},
		{"quiet hours", true, -125, -65, false, "正在：读 guard.ts · 1 小时没动静", true},
		{"plan", true, -12, -1, true, "派出的单：读 guard.ts · 已跑 12 分钟", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := activityDispatch()
			d.StartedAt = at(tc.start)
			if tc.activity {
				d.Activity.LastAt = at(tc.last)
			} else {
				d.Activity = nil
			}
			got, quiet := dispatchActivityLine(d, tc.alongside, testNow)
			if got != tc.want || quiet != tc.quiet {
				t.Fatalf("%q, quiet=%v", got, quiet)
			}
		})
	}
}

func TestRunningDispatches(t *testing.T) {
	owner := heyaapi.DispatchOwner{Kind: "task", Task: 909}
	old, recent, unknown := activityDispatch(), activityDispatch(), activityDispatch()
	old.Activity.LastAt = at(-4)
	recent.StartedAt = at(-20)
	unknown.Activity = nil
	unknown.StartedAt = at(-1)
	tied := old
	tied.Seat = "draft"
	done := activityDispatch()
	done.State = "done"
	done.Activity.LastAt = at(0)
	other := activityDispatch()
	other.Owner.Task = 910
	other.Activity.LastAt = at(0)
	s := appstate.Snapshot{SeatStatus: &heyaapi.SeatStatusResponse{Dispatches: []heyaapi.Dispatch{old, unknown, done, other, recent, tied}}}
	if got := runningDispatches(s, owner); !slices.Equal(got, []heyaapi.Dispatch{recent, tied, old, unknown}) {
		t.Fatalf("running order: %+v", got)
	}
	if line := dispatchLine(s, owner, nil); !strings.HasSuffix(line, " · 读 guard.ts") {
		t.Fatal(line)
	}
	old.Activity = nil
	s.SeatStatus.Dispatches = []heyaapi.Dispatch{unknown, old}
	if got := runningDispatches(s, owner); !slices.Equal(got, []heyaapi.Dispatch{old, unknown}) {
		t.Fatalf("start order without activity: %+v", got)
	}
	s.SeatStatus = nil
	if len(runningDispatches(s, owner)) != 0 {
		t.Fatal("missing status")
	}
}

// The single line under the conversation still uses the latest activity.
func TestDispatchActivityLatest(t *testing.T) {
	owner := heyaapi.DispatchOwner{Kind: "task", Task: 909}
	old, recent, unknown := activityDispatch(), activityDispatch(), activityDispatch()
	old.Activity.LastAt = at(-4)
	recent.StartedAt = at(-20)
	unknown.Activity, unknown.StartedAt = nil, at(-1)
	done, other := activityDispatch(), activityDispatch()
	done.State, done.Activity.LastAt = "done", at(0)
	other.Owner.Task, other.Activity.LastAt = 910, at(0)
	s := appstate.Snapshot{SeatStatus: &heyaapi.SeatStatusResponse{Dispatches: []heyaapi.Dispatch{old, unknown, done, other, recent}}}
	if got := latestRunningDispatch(s, owner); got == nil || got.StartedAt != recent.StartedAt {
		t.Fatalf("latest action: %+v", got)
	}
	old.Activity = nil
	s.SeatStatus.Dispatches = []heyaapi.Dispatch{unknown, old}
	if got := latestRunningDispatch(s, owner); got == nil || got.StartedAt != unknown.StartedAt {
		t.Fatalf("latest start: %+v", got)
	}
	s.SeatStatus = nil
	if latestRunningDispatch(s, owner) != nil {
		t.Fatal("missing status")
	}
}

func TestChildBoardDispatchActivity(t *testing.T) {
	child := heyaapi.TaskChild{ID: 909, Title: "核对守卫", Column: "running"}
	parent := heyaapi.Task{ID: 893, Title: "主任务", Status: "idle", Children: []heyaapi.TaskChild{child}}
	api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: parent}, taskByID: map[int64]heyaapi.TaskDetail{909: {Task: heyaapi.Task{ID: 909, Parent: 893, Title: child.Title, Status: "running"}}}}
	api.seats.Seats = []heyaapi.Seat{{Name: "private-worker", Label: "Runner · Work · Model"}}
	review := activityDispatch()
	review.Seat, review.StartedAt = "review", at(-10)
	review.Activity.LastAt = at(-8)
	review.Activity.Steps = []heyaapi.DispatchActivityStep{{Text: "评审改动", At: at(-8)}}
	draft, fourth := activityDispatch(), activityDispatch()
	draft.Seat, draft.StartedAt = "draft", at(-6)
	fourth.Seat, fourth.StartedAt = "fourth", at(-2)
	draft.Activity, fourth.Activity = nil, nil
	api.seatStatus.Dispatches = []heyaapi.Dispatch{fourth, draft, review, activityDispatch()}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "seat status", func(s appstate.Snapshot) bool { return s.SeatStatus != nil && len(s.Seats) > 0 })
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	// Isolated board uses the same renderer and state without any live server.
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskBoard(c, 893, []heyaapi.TaskChild{child}) }, 340, 740)
	tt.Frame()
	line := "Model · Work — 正在：读 guard.ts · 已跑 12 分钟"
	reviewLine := "review — 正在：评审改动 · 8 分钟没动静"
	for _, label := range []string{line, reviewLine, "draft — 已跑 6 分钟", "还有 1 个座位在做"} {
		mustLabel(t, tt, label)
	}
	first, _ := tt.Find(line)
	second, _ := tt.Find(reviewLine)
	if first.Y >= second.Y || hasLabel(tt, "fourth — 已跑 2 分钟") {
		t.Fatal("board order or three-seat limit")
	}
	p := kit.Colors(false)
	if _, ink := dispatchActivitySeatRow(h.a.state.Snapshot(), review, false, testNow, p); ink != p.Ink3 {
		t.Fatal("quiet seat did not use Ink3")
	}
	if _, ink := dispatchActivitySeatRow(h.a.state.Snapshot(), activityDispatch(), false, testNow, p); ink != p.Ink2 {
		t.Fatal("active seat did not use Ink2")
	}
	mustLabel(t, tt, line)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "board-activity.png"))
	}
	child.Step = "执行计划"
	tt.Frame()
	mustLabel(t, tt, "正在：执行计划")
	mustLabel(t, tt, "Model · Work — 派出的单：读 guard.ts · 已跑 12 分钟")
	mustClick(t, tt, child.Title)
	tt.Frame()
	mustClick(t, tt, line)
	tt.Frame()
	mustLabel(t, tt, "最近 5 步")
	for i, step := range activityDispatch().Activity.Steps {
		mustLabel(t, tt, step.Text+" · "+strconv.Itoa(i+1)+" 分钟前")
	}
	for _, private := range []string{"private-worker", "private-repo"} {
		if strings.Contains(strings.Join(tt.Texts(), "\n"), private) {
			t.Fatal("private dispatch metadata shown")
		}
	}
	// The record header starts folded, toggles, and reads fresh seat data.
	h.a.openChildRecord(893, child)
	snapshot := h.a.state.Snapshot()
	modal := ui.NewTester(func(c *ui.Context) { h.a.childDispatchActivity(c, snapshot, 909, kit.Colors(c.Theme().Dark)) }, 800, 400)
	modal.Frame()
	mustLabel(t, modal, line)
	if hasLabel(modal, "最近 5 步") {
		t.Fatal("steps start expanded")
	}
	mustClick(t, modal, line)
	modal.Frame()
	mustLabel(t, modal, "最近 5 步")
	mustLabel(t, modal, "读 guard.ts · 1 分钟前")
	mustClick(t, modal, reviewLine)
	modal.Frame()
	mustLabel(t, modal, "读 guard.ts · 1 分钟前")
	mustLabel(t, modal, "评审改动 · 8 分钟前")
	mustClick(t, modal, line)
	modal.Frame()
	if hasLabel(modal, "读 guard.ts · 1 分钟前") {
		t.Fatal("steps did not collapse")
	}
	mustLabel(t, modal, "评审改动 · 8 分钟前")
	snapshot.SeatStatus = &heyaapi.SeatStatusResponse{}
	modal.Frame()
	snapshot.SeatStatus.Dispatches = []heyaapi.Dispatch{review}
	modal.Frame()
	if hasLabel(modal, "最近 5 步") {
		t.Fatal("a stopped dispatch kept its expanded state")
	}
	fresh := activityDispatch()
	fresh.Activity.Steps[0].Text = "跑相关测试"
	snapshot.SeatStatus = &heyaapi.SeatStatusResponse{Dispatches: []heyaapi.Dispatch{fresh}}
	modal.Frame()
	mustLabel(t, modal, "Model · Work — 正在：跑相关测试 · 已跑 12 分钟")
	snapshot.SeatStatus.Dispatches[0].Activity = nil
	modal.Frame()
	mustLabel(t, modal, "Model · Work — 已跑 12 分钟")
	mustClick(t, modal, "Model · Work — 已跑 12 分钟")
	modal.Frame()
	if hasLabel(modal, "最近 5 步") {
		t.Fatal("no activity drew steps")
	}
}

func TestDispatchActivityEnglish(t *testing.T) {
	tt := ui.NewTester(func(c *ui.Context) {}, 300, 200)
	showLanguage(t, tt, "en")
	d := activityDispatch()
	for _, tc := range []struct {
		alongside bool
		want      string
	}{{false, "Now: 读 guard.ts · running 12 min"}, {true, "Dispatched: 读 guard.ts · running 12 min"}} {
		if got, _ := dispatchActivityLine(d, tc.alongside, testNow); got != tc.want {
			t.Fatal(got)
		}
	}
	d.Seat = ""
	if got, _ := dispatchActivitySeatRow(appstate.Snapshot{}, d, false, testNow, kit.Colors(false)); got != "Unknown — Now: 读 guard.ts · running 12 min" {
		t.Fatal(got)
	}
	if one, many := locales.DispatchActivityMoreSeats(1), locales.DispatchActivityMoreSeats(2); one != "1 more seat working" || many != "2 more seats working" {
		t.Fatalf("overflow: %q, %q", one, many)
	}

	d.Activity.LastAt = testNow.Add(-8 * time.Minute).UnixMilli()
	if got, _ := dispatchActivityLine(d, false, testNow); got != "Now: 读 guard.ts · 8 min quiet" {
		t.Fatal(got)
	}
}

// A step under a minute old reads "刚刚", not "0 分钟前" (seen in the live app).
func TestDispatchActivityStepJustNow(t *testing.T) {
	if got := locales.DispatchActivityStep("读 guard.ts", 0); got != "读 guard.ts · 刚刚" {
		t.Fatalf("0 minutes: %q", got)
	}
	if got := locales.DispatchActivityStep("读 guard.ts", 3); got != "读 guard.ts · 3 分钟前" {
		t.Fatalf("3 minutes: %q", got)
	}
}
