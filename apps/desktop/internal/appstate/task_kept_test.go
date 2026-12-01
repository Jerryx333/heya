package appstate

import (
	"context"
	"errors"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// A task opened before shows its last record at once while heya is read
// again, and the new record replaces it whole when it comes; a failed
// read leaves the kept one up with the error; unpairing forgets them.
func TestReopenedTaskShowsTheKeptRecordAtOnce(t *testing.T) {
	api := &gatedTask{fakeAPI: &fakeAPI{}, gates: make(chan chan struct{}, 4)}
	s := New(Deps{FrameGap: time.Millisecond, Store: heyaapi.NewMemoryStore()})
	s.api = api
	ctx := context.Background()
	record := func(id int64, text string) {
		api.mu.Lock()
		api.task = heyaapi.TaskDetail{Task: heyaapi.Task{ID: id}, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", Text: text}}}
		api.mu.Unlock()
	}
	open := func(id int64) (shown *heyaapi.TaskDetail, finish func()) {
		done := make(chan struct{})
		go func() { s.OpenTask(ctx, id); close(done) }()
		gate := <-api.gates
		shown = s.Snapshot().Task
		return shown, func() { close(gate); <-done }
	}
	text := func(d *heyaapi.TaskDetail) string {
		if d == nil || len(d.Timeline) == 0 {
			return ""
		}
		return d.Timeline[0].Text
	}

	record(7, "第一版")
	shown, finish := open(7)
	if shown != nil {
		t.Fatalf("a task never opened showed %q before heya answered", text(shown))
	}
	finish()
	record(8, "八号")
	_, finish = open(8)
	finish()

	record(7, "第二版")
	shown, finish = open(7)
	if text(shown) != "第一版" || shown.Task.ID != 7 || !s.Snapshot().TaskLoading {
		t.Fatalf("reopening showed %q (loading %v), want the kept 第一版 while reading", text(shown), s.Snapshot().TaskLoading)
	}
	finish()
	if got := text(s.Snapshot().Task); got != "第二版" {
		t.Fatalf("heya's new record did not replace the kept one: %q", got)
	}

	api.fakeAPI.mu.Lock()
	api.taskErr = errors.New("offline")
	api.fakeAPI.mu.Unlock()
	_, finish = open(8)
	finish()
	if snap := s.Snapshot(); text(snap.Task) != "八号" || snap.TaskError == "" {
		t.Fatalf("a failed read should keep the record up and say why: %q, error %q", text(snap.Task), snap.TaskError)
	}

	_ = s.Unpair()
	s.mu.Lock()
	kept := len(s.kept.records)
	s.mu.Unlock()
	if kept != 0 {
		t.Fatalf("unpairing kept %d records", kept)
	}
}

// Only the latest keptMax tasks are kept; a read answered late does not put
// back an older record over a later read's (codex 评审).
func TestKeptRecordsAreCappedAndInOrder(t *testing.T) {
	var k keptTasks
	var reads int64
	next := func() int64 { reads++; return reads }
	for id := int64(1); id <= keptMax+5; id++ {
		k.keep(&heyaapi.TaskDetail{Task: heyaapi.Task{ID: id}}, next())
	}
	k.keep(&heyaapi.TaskDetail{Task: heyaapi.Task{ID: 10}}, next())
	if len(k.records) != keptMax || k.get(1) != nil || k.get(10) == nil || k.records[len(k.records)-1].detail.Task.ID != 10 {
		t.Fatalf("kept %d, want the newest %d with 10 last", len(k.records), keptMax)
	}
	early, late := next(), next()
	k.keep(&heyaapi.TaskDetail{Task: heyaapi.Task{ID: 10, Title: "新"}}, late)
	k.keep(&heyaapi.TaskDetail{Task: heyaapi.Task{ID: 10, Title: "旧"}}, early)
	if got := k.get(10).Task.Title; got != "新" {
		t.Fatalf("the late answer of an earlier read replaced the later one: %q", got)
	}
}

// A read answered after unpairing is not kept for the next heya (codex 评审).
func TestReadAfterUnpairIsNotKept(t *testing.T) {
	api := &gatedTask{fakeAPI: &fakeAPI{task: heyaapi.TaskDetail{Task: heyaapi.Task{ID: 7}}}, gates: make(chan chan struct{}, 4)}
	s := New(Deps{FrameGap: time.Millisecond, Store: heyaapi.NewMemoryStore()})
	s.api = api
	done := make(chan struct{})
	go func() { s.OpenTask(context.Background(), 7); close(done) }()
	gate := <-api.gates
	_ = s.Unpair()
	close(gate)
	<-done
	s.mu.Lock()
	kept := s.kept.get(7)
	s.mu.Unlock()
	if kept != nil {
		t.Fatal("the old heya's answer was kept after unpairing")
	}
}
