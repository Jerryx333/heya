package today

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"
	"math"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
	"testing"
	"time"
)

type testHost struct {
	now  func() time.Time
	read func(context.Context) (heyaapi.TodayView, error)
}

func (h *testHost) Now() time.Time                                          { return h.now() }
func (*testHost) Context() context.Context                                  { return context.Background() }
func (*testHost) Run(work func())                                           { work() }
func (*testHost) Update(apply func())                                       { apply() }
func (h *testHost) ReadToday(ctx context.Context) (heyaapi.TodayView, error) { return h.read(ctx) }

// Numbers and cells transcribed from C1.html (2026-11-18), with sub-minute
// inactive agents merged into Other as the current /app/today contract requires.
//
//go:embed testdata/today-c1.json
var todayC1 []byte

func todayFixture(t *testing.T) heyaapi.TodayView {
	t.Helper()
	var v heyaapi.TodayView
	if err := json.Unmarshal(todayC1, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestTodayPendingRefreshBounded(t *testing.T) {
	v := todayFixture(t)
	v.Machines = []heyaapi.TodayMachine{{Name: "one", Why: "pending"}, {Name: "two", Why: "pending"}, {Name: "three", Why: "pending"}}
	reads := 0
	api := &testHost{read: func(context.Context) (heyaapi.TodayView, error) { reads++; return v, nil }}
	host := api
	h := New(host)
	now := time.UnixMilli(v.To)
	host.now = func() time.Time { return now }
	h.Enter()
	h.Refresh(now)
	for retry := 1; retry <= 3; retry++ {
		due := now.Add(3500 * time.Millisecond)
		if !h.next.Equal(due) {
			t.Fatalf("retry %d next=%v want=%v", retry, h.next, due)
		}
		// Repeated focus before the deadline must neither read nor consume a retry.
		now = due.Add(-time.Second)
		h.Activate()
		h.Refresh(now)
		h.Activate()
		h.Refresh(now)
		if reads != retry || !h.next.Equal(due) {
			t.Fatalf("focus consumed retry %d: reads=%d next=%v", retry, reads, h.next)
		}
		now = due
		// Focus exactly at the deadline also counts as the due retry.
		h.Activate()
		h.Refresh(now)
		if reads != retry+1 {
			t.Fatalf("retry %d reads=%d", retry, reads)
		}
		// First two peers timed out, the third is still queued/in flight.
		v.Machines[0].Why, v.Machines[1].Why = "offline", "offline"
	}
	if !h.next.Equal(now.Add(time.Minute)) {
		t.Fatal("pending became unbounded polling")
	}
	h.Refresh(now.Add(3500 * time.Millisecond))
	if reads != 4 {
		t.Fatalf("too many retries: %d", reads)
	}
	h.Activate()
	h.Refresh(now)
	if !h.next.Equal(now.Add(time.Minute)) {
		t.Fatal("activation rearmed exhausted retries")
	}
	now = now.Add(time.Minute)
	h.Refresh(now)
	if !h.next.Equal(now.Add(time.Minute)) {
		t.Fatal("minute refresh reset retry budget")
	}
	h.Left()
	h.Enter()
	h.Refresh(now)
	if !h.next.Equal(now.Add(3500 * time.Millisecond)) {
		t.Fatal("reopening did not reset retries")
	}
	v.Machines[2] = heyaapi.TodayMachine{Name: "three", OK: true, AsOf: v.To}
	now = now.Add(3500 * time.Millisecond)
	h.Refresh(now)
	if !h.data.Machines[2].OK || !h.next.Equal(now.Add(time.Minute)) {
		t.Fatal("resolved pending kept retrying")
	}
	// 次数用完后又全部取到，就清零：之后（例如跨午夜）再出现 pending，下一次刷新仍会补拉。
	h.pendingRetries = todayPendingLimit
	now = now.Add(time.Minute)
	h.Refresh(now)
	v.Machines[2] = heyaapi.TodayMachine{Name: "three", Why: "pending"}
	now = now.Add(time.Minute)
	h.Refresh(now)
	if !h.next.Equal(now.Add(3500 * time.Millisecond)) {
		t.Fatal("pending after resolve did not retry")
	}
	h.Left()
	v.Machines[2].Why = "pending"
	h.Enter()
	h.Refresh(now)
	h.Left()
	if !h.next.IsZero() || h.visible {
		t.Fatal("leaving kept retry scheduled")
	}
}

func TestTodayFailedRefreshSharesPendingBudget(t *testing.T) {
	v := todayFixture(t)
	v.Machines = []heyaapi.TodayMachine{{Name: "peer", Why: "pending"}}
	reads, fail := 0, false
	api := &testHost{read: func(context.Context) (heyaapi.TodayView, error) {
		reads++
		if fail {
			return heyaapi.TodayView{}, errors.New("disconnected")
		}
		return v, nil
	}}
	host := api
	h := New(host)
	now := time.UnixMilli(v.To)
	host.now = func() time.Time { return now }
	h.Enter()
	h.Refresh(now)
	// pending 后连接断开，失败和 pending 必须共用三次预算。
	fail = true
	for retry := 1; retry <= 3; retry++ {
		due := now.Add(3500 * time.Millisecond)
		if !h.next.Equal(due) || h.pendingRetries != retry-1 {
			t.Fatalf("retry %d next=%v count=%d", retry, h.next, h.pendingRetries)
		}
		now = due.Add(-time.Millisecond)
		h.Activate()
		h.Refresh(now)
		if reads != retry {
			t.Fatal("focus consumed retry early")
		}
		now = due
		h.Refresh(now)
		if reads != retry+1 || !h.failed || !h.ready || h.data.UpdatedAt != v.UpdatedAt {
			t.Fatal("failed retry lost cached data or failure state")
		}
	}
	if !h.next.Equal(now.Add(time.Minute)) || !h.pendingDue.IsZero() {
		t.Fatal("failures became unbounded polling")
	}
	h.Refresh(now.Add(3500 * time.Millisecond))
	if reads != 4 {
		t.Fatal("exhausted budget still retried")
	}
	// 成功且没有 pending 才清零；之后失败重新获得补拉预算。
	fail = false
	v.Machines[0] = heyaapi.TodayMachine{Name: "peer", OK: true, AsOf: v.To}
	now = now.Add(time.Minute)
	h.Refresh(now)
	if h.failed || h.pendingRetries != 0 || !h.next.Equal(now.Add(time.Minute)) {
		t.Fatal("successful read did not reset retry state")
	}
	fail = true
	now = now.Add(time.Minute)
	h.Refresh(now)
	if !h.next.Equal(now.Add(3500 * time.Millisecond)) {
		t.Fatal("new failure did not retry")
	}
	h.Left()
	if !h.pendingDue.IsZero() || !h.next.IsZero() || h.visible {
		t.Fatal("leaving retained a failed-read retry")
	}
	// 没缓存时第一次就失败也会补拉；离开时到达的失败不能重新排队。
	h = New(host)
	h.Enter()
	h.Refresh(now)
	if h.ready || !h.failed || !h.next.Equal(now.Add(3500*time.Millisecond)) {
		t.Fatal("initial failure did not retry")
	}
	host.read = func(context.Context) (heyaapi.TodayView, error) {
		h.Left()
		return heyaapi.TodayView{}, errors.New("late failure")
	}
	now = now.Add(3500 * time.Millisecond)
	h.Refresh(now)
	if !h.pendingDue.IsZero() || h.visible {
		t.Fatal("late failure scheduled a retry after leaving")
	}
}

func TestTodayPolarHit(t *testing.T) {
	for _, rect := range []ui.Rect{{W: 510, H: 500}, {X: 37, Y: 61, W: 464, H: 455}} {
		s, ox, oy := todayGeometry(rect)
		for ring := 0; ring < 8; ring++ {
			for cell := 0; cell < 96; cell++ {
				x, y := todayPoint(float64(207-ring*20), (float64(cell)+.5)*todayStep)
				r, n, ok := todayHit(ox+x*s, oy+y*s, rect, 8)
				if !ok || r != ring || n != cell {
					t.Fatalf("ring %d cell %d: %d/%d/%v", ring, cell, r, n, ok)
				}
			}
		}
		for _, pt := range [][2]float32{{255, 250}, {255, 43}, {255, 53}, {0, 0}} {
			if _, _, ok := todayHit(ox+pt[0]*s, oy+pt[1]*s, rect, 8); ok {
				t.Fatalf("gap/center hit: %v", pt)
			}
		}
	}
}

func TestTodayTooltipAndKeyboard(t *testing.T) {
	v := todayFixture(t)
	v.Rings[1].Cells[44] = 50 * 60000
	v.Rings[1].Tasks[44] = []int64{1124, 1125}
	if got := todayTip(v.Rings[1], 44); got != "Codex · 11:00–11:15\n干了 50 分\n任务 #1124、#1125" {
		t.Fatal(got)
	}
	if got := todayTip(heyaapi.TodayRing{Name: "Codex"}, 1); got != "Codex · 00:15–00:30 · 没干活" {
		t.Fatal(got)
	}
	if got := todayTip(v.Rings[0], 0); !strings.Contains(got, "等你批准 11 分") {
		t.Fatal(got)
	}
	tt := ui.NewTester(func(c *ui.Context) { todayClock(c, v, time.UnixMilli(v.To)) }, 510, 500)
	tt.Frame()
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	if !tt.Focused(todayTip(v.Rings[0], 0)) {
		t.Fatal("first cell not focused")
	}
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	if !tt.Focused(todayTip(v.Rings[0], 1)) {
		t.Fatal("second cell not focused")
	}
	if !tt.HasText(todayTip(v.Rings[0], 1)) {
		t.Fatal("keyboard tooltip did not appear", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tip := todayTip(v.Rings[1], 44)
	rect, ok := tt.Find(tip)
	if !ok {
		t.Fatal("missing cell element")
	}
	scale, ox, oy := todayGeometry(rect)
	x, y := todayPoint(187, 44.5*todayStep)
	tt.Move(ox+x*scale, oy+y*scale)
	tt.Advance(time.Second)
	tt.Frame()
	if !tt.HasText(tip) {
		t.Fatal("hover tooltip did not appear", tt.Texts())
	}
}

func TestTodayOtherComputerTasks(t *testing.T) {
	v := todayFixture(t)
	v.Heya.Tasks = []int64{80}
	v.Heya.OtherTasks = 2
	v.Rings[0].OtherTasks = make([]int, 96)
	v.Rings[0].OtherTasks[0] = 2
	v.Rings[0].Tasks[0] = []int64{80}
	tt := ui.NewTester(func(c *ui.Context) { todayRanking(c, v) }, 400, 800)
	showLanguage(t, tt, "zh-Hans")
	tt.Frame()
	if !tt.HasText("Heya（3 个任务）") {
		t.Fatal(tt.Texts())
	}
	if tip := todayTip(v.Rings[0], 0); !strings.Contains(tip, "任务 #80") || !strings.Contains(tip, "另有 2 个其他电脑的任务") {
		t.Fatal(tip)
	}
	showLanguage(t, tt, "en")
	if tip := todayTip(v.Rings[0], 0); !strings.Contains(tip, "Plus 2 tasks from other computers") {
		t.Fatal(tip)
	}
	v.Rings[0].OtherTasks[0] = 0
	if tip := todayTip(v.Rings[0], 0); strings.Contains(tip, "Plus") {
		t.Fatal(tip)
	}
}

func TestTodayRefreshLifecycle(t *testing.T) {
	v := todayFixture(t)
	reads := 0
	api := &testHost{read: func(context.Context) (heyaapi.TodayView, error) { reads++; return v, nil }}
	host := api
	h := New(host)
	now := time.UnixMilli(v.To)
	host.now = func() time.Time { return now }
	h.Enter()
	h.Refresh(now)
	h.Refresh(now.Add(59 * time.Second))
	if reads != 1 {
		t.Fatalf("reads %d", reads)
	}
	h.Refresh(now.Add(time.Minute))
	if reads != 2 {
		t.Fatalf("reads %d", reads)
	}
	h.Activate()
	h.Refresh(now.Add(time.Minute))
	if reads != 3 {
		t.Fatalf("activation reads %d", reads)
	}
	h.Left()
	if h.visible || h.cancel != nil {
		t.Fatal("leaving kept request alive")
	}

	// A slow old call returns after an activation's new call has landed.
	h.Enter()
	calls := 0
	host.read = func(ctx context.Context) (heyaapi.TodayView, error) {
		calls++
		out := v
		if calls == 1 {
			h.Activate()
			h.Refresh(now)
			out.UpdatedAt = 1
		} else {
			out.UpdatedAt = 2
		}
		return out, nil
	}
	h.Refresh(now)
	if h.data.UpdatedAt != 2 {
		t.Fatal("late response replaced newer data")
	}
	host.read = func(context.Context) (heyaapi.TodayView, error) {
		h.Left()
		out := v
		out.UpdatedAt = 3
		return out, nil
	}
	h.Activate()
	h.Refresh(now)
	if h.data.UpdatedAt != 2 {
		t.Fatal("response landed after leaving")
	}
}

func TestTodayDurationLevelsAndEmpty(t *testing.T) {
	for ms, want := range map[float64]string{2100: "2 秒", 45600: "46 秒", 59400: "59 秒", 59600: "1 分", 90000: "2 分",
		691500: "12 分", 21611200: "6 小时", 16706700: "4 小时 38 分"} {
		if got := todayDuration(ms); got != want {
			t.Errorf("%v: %s", ms, got)
		}
	}
	for i, ms := range []float64{0, 1, 60001, 360001, 900001} {
		if got := todayLevel(ms, []float64{60000, 360000, 900000}); got != i {
			t.Errorf("level %v = %d", ms, got)
		}
	}
	v := todayFixture(t)
	// C1 rounds its headline to 16,706.7 seconds; its cells total 16,707.18.
	if math.Abs(todayTotal(v.Rings[0])-16707180) > 1 || v.Heya.WorkMs != 16706700 {
		t.Fatal("fixture changed from C1 source values")
	}
	if todayExtra(heyaapi.TodayResults{}) != "" {
		t.Fatal("zero extras shown")
	}
}

func showLanguage(t *testing.T, tt *ui.Tester, tag string) {
	t.Helper()
	i18n.SetLocaleFunc(func() string { return tag })
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	tt.SetLocale(tag)
	tt.Frame()
}
