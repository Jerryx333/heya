package main

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// previewResume is what a test's daemon says a switch would do, by test API; a test API not in it is a
// daemon from before, which refuses the field.
var previewResume sync.Map

func (f *testAPI) PreviewTaskSeat(_ context.Context, id int64, seat, _, _ string) (heyaapi.TaskSeatSwitched, error) {
	resume, ok := previewResume.Load(f)
	if !ok {
		return heyaapi.TaskSeatSwitched{}, errors.New("invalid")
	}
	return heyaapi.TaskSeatSwitched{Seat: seat, Changed: true, Resume: resume.(bool)}, nil
}

// TestTaskSwitchPreviewAndSameProvider ( ⑦, 需求屏 10): a switch that starts a new conversation is
// said first and needs a yes; one that carries on goes at once; a task stopped for a used-up quota greys another
// sign-in of the same provider, with the reason, and picking it does nothing.
func TestTaskSwitchPreviewAndSameProvider(t *testing.T) {
	seat, effort := "codex-one", "high"
	task := heyaapi.Task{ID: 9, Title: "修登录页", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/app", Seat: &seat, Effort: &effort,
		StopBlocked: []string{"codex-two"}}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{
		{Name: "codex-one", Label: "ChatGPT 一号", Adapter: "codex", CanLead: true, Billing: "subscription"},
		{Name: "codex-two", Label: "ChatGPT 二号", Adapter: "codex", CanLead: true, Billing: "subscription"},
		{Name: "claude-work", Label: "Claude 干活", Adapter: "claude", CanLead: true, Billing: "subscription"},
	}}}
	previewResume.Store(api, false)
	t.Cleanup(func() { previewResume.Delete(api) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	asker := &meteredAsker{}
	h.a.confirm = asker.confirm
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 3 })
	mustClick(t, tt, "修登录页")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	// group: one of the menu's Agent · 供应商 groups.
	open := func(group string) {
		mustClick(t, tt, "ChatGPT 一号 · 高")
		tt.Frame()
		mustClick(t, tt, group)
		tt.Frame()
	}

	// Another sign-in of the same provider: greyed with its reason; picking it neither asks nor switches.
	open("Codex")
	mustLabel(t, tt, "同一家的另一个号：额度用完不换号")
	mustClick(t, tt, "ChatGPT 二号")
	time.Sleep(80 * time.Millisecond)
	if asker.count() != 0 || len(api.seatSwitched()) != 0 {
		t.Fatalf("同一家的另一个号不该能换：问了 %d 次，换了 %v", asker.count(), api.seatSwitched())
	}

	// Another provider, a new conversation: said first; no keeps it where it is.
	h.a.taskModelMenu = false
	tt.Frame()
	open("Claude")
	mustClick(t, tt, "Claude 干活")
	h.waitUntil(t, "先预告开新对话", func(appstate.Snapshot) bool { return asker.count() == 1 })
	asker.mu.Lock()
	said := asker.asked[0]
	asker.mu.Unlock()
	if !strings.Contains(said, "接不上原来的对话") || !strings.Contains(said, "这一轮做完才换") {
		t.Fatalf("预告没说清：%q", said)
	}
	time.Sleep(50 * time.Millisecond)
	if got := api.seatSwitched(); len(got) != 0 {
		t.Fatalf("没同意还换了：%v", got)
	}
	// Yes: it switches.
	asker.say(true)
	tt.Frame()
	open("Claude")
	mustClick(t, tt, "Claude 干活")
	h.waitUntil(t, "同意后换", func(appstate.Snapshot) bool { return len(api.seatSwitched()) == 1 })
	if want := []string{"9 claude-work "}; !reflect.DeepEqual(api.seatSwitched(), want) {
		t.Fatalf("换得不对：%v", api.seatSwitched())
	}

	// One that carries on the conversation is not asked about.
	previewResume.Store(api, true)
	asker.say(false)
	before := asker.count()
	tt.Frame()
	open("Claude")
	mustClick(t, tt, "Claude 干活")
	h.waitUntil(t, "接着原对话直接换", func(appstate.Snapshot) bool { return len(api.seatSwitched()) == 2 })
	if asker.count() != before {
		t.Fatalf("接着原对话不该问：问了 %d 次", asker.count()-before)
	}
}
