package main

import (
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// meteredAsker stands in for the confirm dialog: it notes what it was asked and answers as told.
type meteredAsker struct {
	mu     sync.Mutex
	asked  []string
	answer bool
}

func (m *meteredAsker) confirm(_, message, _, _ string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.asked = append(m.asked, message)
	return m.answer
}

func (m *meteredAsker) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.asked)
}

func (m *meteredAsker) say(answer bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.answer = answer
}

func (api *testAPI) selectionSwitched() []string {
	api.mu.Lock()
	defer api.mu.Unlock()
	return append([]string(nil), api.selectionSwitches...)
}

func (api *testAPI) seatSwitched() []string {
	api.mu.Lock()
	defer api.mu.Unlock()
	return append([]string(nil), api.seatSwitches...)
}

// TestPeerTaskSelectionMeteredAsksFirst: on the computer running it only a metered account runs DeepSeek.
// The model is no longer grey: it says 按量, and picking it asks first. No: nothing is sent. Yes: the selection
// goes with meteredOk. A subscription model is switched to without a question, as before.
func TestPeerTaskSelectionMeteredAsksFirst(t *testing.T) {
	str := func(value string) *string { return &value }
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	asker := &meteredAsker{}
	h.a.confirm = asker.confirm
	medium := "medium"
	opus := heyaapi.Selection{Model: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Effort: &medium}
	options := heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: str("anthropic"), Efforts: []*string{str("medium")}},
			{Choice: "openai/gpt-6.1-sol", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-6.1-sol"}, Label: "GPT-6.1-Sol", Maker: str("openai"), Efforts: []*string{str("high")}},
			{Choice: "deepseek/deepseek-v4-1-flash-1017", Selection: heyaapi.ModelRef{NS: "deepseek", ID: "deepseek-v4-1-flash-1017"}, Label: "DeepSeek V4.1 Flash", Maker: str("deepseek"), Efforts: []*string{str("low")}},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "B", Name: "Studio"}},
		Cells: []heyaapi.TaskCell{
			{Choice: "anthropic/claude-opus-5-5", Effort: str("medium"), Computer: "B", State: "ready"},
			{Choice: "openai/gpt-6.1-sol", Effort: str("high"), Computer: "B", State: "ready"},
			{Choice: "deepseek/deepseek-v4-1-flash-1017", Effort: str("low"), Computer: "B", State: "metered-consent"},
		},
	}
	h.a.taskSelection = taskSelectionTable{options: &options, at: h.a.now()}
	task := heyaapi.Task{ID: 21, Status: "idle", Machine: "peer:B", Selection: &opus}
	h.a.taskModelMenu = true
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskModelChip(c, task, nil, h.a.state.Snapshot()) }, 900, 600)
	tt.Frame()
	mustClick(t, tt, "DeepSeek")
	tt.Frame()
	mustLabel(t, tt, "按量")

	// Cancelled: asked once, nothing sent.
	mustClick(t, tt, "DeepSeek V4.1 Flash")
	h.waitUntil(t, "先问按量", func(appstate.Snapshot) bool { return asker.count() == 1 })
	time.Sleep(50 * time.Millisecond)
	if got := api.selectionSwitched(); len(got) != 0 {
		t.Fatalf("取消了还换了：%v", got)
	}

	// Confirmed: the selection goes with the yes.
	asker.say(true)
	h.a.taskModelMenu = true
	tt.Frame()
	mustClick(t, tt, "DeepSeek")
	tt.Frame()
	mustClick(t, tt, "DeepSeek V4.1 Flash")
	h.waitUntil(t, "确认后换过去", func(appstate.Snapshot) bool { return len(api.selectionSwitched()) == 1 })
	if want := []string{"21 deepseek/deepseek-v4-1-flash-1017 low metered"}; !reflect.DeepEqual(api.selectionSwitched(), want) {
		t.Fatalf("该带上按量同意：%v", api.selectionSwitched())
	}

	// A subscription model: no question, no yes sent.
	h.a.taskModelMenu = true
	tt.Frame()
	mustClick(t, tt, "OpenAI")
	tt.Frame()
	mustClick(t, tt, "GPT-6.1-Sol")
	h.waitUntil(t, "订阅模型照换", func(appstate.Snapshot) bool { return len(api.selectionSwitched()) == 2 })
	if got := api.selectionSwitched()[1]; got != "21 openai/gpt-6.1-sol high" {
		t.Fatalf("订阅模型不该带按量同意：%v", got)
	}
	if asker.count() != 2 {
		t.Fatalf("订阅模型不该问：%v", asker.asked)
	}
}

// TestTaskModelChipMeteredSeatAsksFirst: a task of this Mac's moving to a seat whose account bills by
// use: the row says 按量, the pick asks, and only a yes moves it, with meteredOk. Other seats move as before.
func TestTaskModelChipMeteredSeatAsksFirst(t *testing.T) {
	seat, effort := "claude-work", "max"
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Effort: &effort}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{
		{Name: "claude-work", Label: "干活", Adapter: "claude", CanLead: true, Billing: "subscription"},
		{Name: "codex-review", Label: "审稿", Adapter: "codex", CanLead: true, Billing: "metered"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	asker := &meteredAsker{}
	h.a.confirm = asker.confirm
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 2 })
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	open := func() {
		mustClick(t, tt, "干活 · 最高")
		tt.Frame()
		mustClick(t, tt, "Codex")
		tt.Frame()
	}
	open()
	mustLabel(t, tt, "按量")
	mustClick(t, tt, "审稿")
	h.waitUntil(t, "先问按量", func(appstate.Snapshot) bool { return asker.count() == 1 })
	time.Sleep(50 * time.Millisecond)
	if got := api.seatSwitched(); len(got) != 0 {
		t.Fatalf("取消了还换了：%v", got)
	}
	asker.say(true)
	tt.Frame()
	open()
	mustClick(t, tt, "审稿")
	h.waitUntil(t, "确认后换座位", func(appstate.Snapshot) bool { return len(api.seatSwitched()) == 1 })
	if want := []string{"7 codex-review  metered"}; !reflect.DeepEqual(api.seatSwitched(), want) {
		t.Fatalf("该带上按量同意：%v", api.seatSwitched())
	}
}

func TestMeteredSeatReadsBilling(t *testing.T) {
	seats := []heyaapi.Seat{{Name: "claude-opus", Pick: "claude-code/api:claude-opus-5-5@high", Billing: "metered"}, {Name: "codex", Billing: "subscription"}, {Name: "old"}}
	for name, want := range map[string]bool{"claude-opus": true, "claude-code/api:claude-opus-5-5@high": true, "codex": false, "old": false, "missing": false} {
		if got := meteredSeat(seats, name); got != want {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
}
