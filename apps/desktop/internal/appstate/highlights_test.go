package appstate

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type fakeHighlights struct {
	data      heyaapi.Highlights
	err       error
	reads     int
	dismissed []string
	dismissEr error
}

func (f *fakeAPI) Highlights(context.Context) (heyaapi.Highlights, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.highlights.reads++
	return f.highlights.data, f.highlights.err
}

func (f *fakeAPI) DismissHighlight(_ context.Context, item heyaapi.HighlightItem) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.highlights.dismissed = append(f.highlights.dismissed, item.Key())
	return f.highlights.dismissEr
}

func (f *fakeAPI) highlightReads() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.highlights.reads
}

// TestHighlightsReadAndDismiss: the page reads on opening; 知道了 takes the
// alert out at once; a failed one says why and keeps it; an old heya's 404
// says so.
func TestHighlightsReadAndDismiss(t *testing.T) {
	api := &fakeAPI{highlights: fakeHighlights{data: heyaapi.Highlights{Pending: heyaapi.HighlightsPending{
		Alerts: []heyaapi.HighlightItem{{EventID: 1, Line: "卡在弹窗"}, {EventID: 2, Line: "模型调用失败"}, {Task: 404, Ref: "report:task-report:404:3", Line: "有问题：没成交"}}}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.OpenHighlights(ctx)
	if view := s.Snapshot().Highlights; !view.Ready || len(view.Data.Pending.Alerts) != 3 {
		t.Fatal(view)
	}
	s.DismissHighlight(ctx, heyaapi.HighlightItem{EventID: 1})
	// A task's flagged run  goes by its report.
	s.DismissHighlight(ctx, heyaapi.HighlightItem{Task: 404, Ref: "report:task-report:404:3"})
	if view := s.Snapshot().Highlights; len(view.Data.Pending.Alerts) != 1 || view.Data.Pending.Alerts[0].EventID != 2 || view.Dismissing != "" {
		t.Fatal(view)
	}
	if got := api.highlights.dismissed; len(got) != 2 || got[1] != "report:task-report:404:3" {
		t.Fatal(got)
	}
	api.highlights.dismissEr = &heyaapi.Error{Status: 500, Code: "internal"}
	s.DismissHighlight(ctx, heyaapi.HighlightItem{EventID: 2})
	if view := s.Snapshot().Highlights; len(view.Data.Pending.Alerts) != 1 || view.DismissFailed != "event:2" || view.DismissErr == "" {
		t.Fatal(view)
	}
	api.highlights.err = &heyaapi.Error{Status: 404, Code: "not-found"}
	s.RefreshHighlights(ctx)
	if view := s.Snapshot().Highlights; view.Err == "" || !view.Ready {
		t.Fatal(view)
	}
}

// TestHighlightsFollowFrames: before the page opens no frame reads it; after,
// event, pending and alerts frames do, those within a second as one read.
func TestHighlightsFollowFrames(t *testing.T) {
	defer func(gap time.Duration) { highlightsGap = gap }(highlightsGap)
	highlightsGap = 150 * time.Millisecond
	api := &fakeAPI{}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.HandleFrame(ctx, "alerts", json.RawMessage(`{"alerts":[]}`))
	time.Sleep(50 * time.Millisecond)
	if n := api.highlightReads(); n != 0 {
		t.Fatalf("read before the page opened: %d", n)
	}
	s.OpenHighlights(ctx)
	s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 5, Kind: "out", Text: "x"}})
	s.HandleFrame(ctx, "alerts", json.RawMessage(`{"alerts":[]}`))
	s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 6, Kind: "out", Text: "y"}})
	deadline := time.Now().Add(2 * time.Second)
	for api.highlightReads() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(400 * time.Millisecond)
	// The opening, the first frame at once, then one for the two after it.
	if n := api.highlightReads(); n != 3 {
		t.Fatalf("reads: %d", n)
	}
}

// TestHighlightsFollowTaskReports: a tasks frame reads the open page again
// only when a task has a report the last list did not show, as a scheduled
// turn in a task is one of today's digests.
func TestHighlightsFollowTaskReports(t *testing.T) {
	defer func(gap time.Duration) { highlightsGap = gap }(highlightsGap)
	highlightsGap = 20 * time.Millisecond
	api := &fakeAPI{}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.OpenHighlights(ctx)
	settle := func(want int) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for api.highlightReads() < want && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
		time.Sleep(80 * time.Millisecond)
		if n := api.highlightReads(); n != want {
			t.Fatalf("reads: %d, want %d", n, want)
		}
	}
	tasks := func(report string) json.RawMessage {
		return json.RawMessage(`{"tasks":[{"id":383,"title":"读邮箱","status":"running","latestReport":"` + report + `"}]}`)
	}
	s.HandleFrame(ctx, "tasks", tasks(""))
	settle(1)
	s.HandleFrame(ctx, "tasks", tasks("task-report:a"))
	settle(2)
	s.HandleFrame(ctx, "tasks", tasks("task-report:a"))
	settle(2)
}
