package appstate

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// snapTask answers each read with the record as it stood when the read was
// asked, released by its gate: over a slow link a read asked earlier may come
// back later.
type snapTask struct {
	*fakeAPI
	gates chan chan struct{}
}

func (f *snapTask) Task(ctx context.Context, id int64) (heyaapi.TaskDetail, error) {
	detail, err := f.fakeAPI.Task(ctx, id)
	gate := make(chan struct{})
	f.gates <- gate
	<-gate
	return detail, err
}

// A read asked while the task ran that comes back after one asked once it
// went idle does not put Running back over the idle record: the page would
// say 进行中 and hide「按建议做」until the owner spoke.
func TestLateReadDoesNotPutBackAnOlderRecord(t *testing.T) {
	api := &snapTask{fakeAPI: &fakeAPI{}, gates: make(chan chan struct{}, 4)}
	s := New(Deps{FrameGap: time.Millisecond, Store: heyaapi.NewMemoryStore()})
	s.api = api
	s.mu.Lock()
	s.taskID = 924
	s.mu.Unlock()
	set := func(status string) {
		api.mu.Lock()
		api.task = heyaapi.TaskDetail{Task: heyaapi.Task{ID: 924, Status: status}, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", Text: "要你定：做不做？"}}}
		api.mu.Unlock()
	}
	ctx := context.Background()
	var wg sync.WaitGroup
	read := func() chan struct{} {
		wg.Add(1)
		go func() { defer wg.Done(); s.RefreshTask(ctx, 924) }()
		return <-api.gates
	}

	set("running")
	early := read()
	set("idle")
	late := read()
	close(late)
	time.Sleep(20 * time.Millisecond)
	close(early)
	wg.Wait()

	if got := s.Snapshot().Task; got == nil || got.Task.Status != "idle" {
		t.Fatalf("the page shows %+v, want the idle record of the later read", got)
	}
	s.mu.Lock()
	kept := s.kept.get(924)
	s.mu.Unlock()
	if kept == nil || kept.Task.Status != "idle" {
		t.Fatalf("kept %+v, want idle", kept)
	}
}

// The latest answer wins, a failure too: a read asked earlier that succeeds
// after a later one failed does not take the error away (codex-sol 评审).
func TestLateReadDoesNotUndoALaterFailure(t *testing.T) {
	api := &snapTask{fakeAPI: &fakeAPI{}, gates: make(chan chan struct{}, 4)}
	s := New(Deps{FrameGap: time.Millisecond, Store: heyaapi.NewMemoryStore()})
	s.api = api
	s.mu.Lock()
	s.taskID = 924
	s.mu.Unlock()
	ctx := context.Background()
	var wg sync.WaitGroup
	read := func() chan struct{} {
		wg.Add(1)
		go func() { defer wg.Done(); s.RefreshTask(ctx, 924) }()
		return <-api.gates
	}
	api.mu.Lock()
	api.task = heyaapi.TaskDetail{Task: heyaapi.Task{ID: 924, Status: "running"}}
	api.mu.Unlock()
	early := read()
	api.mu.Lock()
	api.taskErr = errors.New("gone")
	api.mu.Unlock()
	late := read()
	close(late)
	time.Sleep(20 * time.Millisecond)
	close(early)
	wg.Wait()
	if snap := s.Snapshot(); snap.TaskError == "" || snap.Task != nil {
		t.Fatalf("the earlier read undid the later failure: task %+v, error %q", snap.Task, snap.TaskError)
	}
}
