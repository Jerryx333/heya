package appstate

import (
	"context"
	"strconv"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// slowTodos holds every read of the open items until gate closes, as a heya
// reached through a slow tunnel does.
type slowTodos struct {
	*fakeAPI
	gate    chan struct{}
	entered chan struct{} // one for each read that began
}

func (f *slowTodos) Todos(ctx context.Context) (heyaapi.TodoList, error) {
	f.entered <- struct{}{}
	<-f.gate
	return f.fakeAPI.Todos(ctx)
}

// A slow read a frame asks for no longer holds the next frames: the list says
// what heya says now, and the reads asked meanwhile are one more, not one each.
func TestSlowReadsDoNotHoldTheTasksFrames(t *testing.T) {
	api := &slowTodos{fakeAPI: &fakeAPI{}, gate: make(chan struct{}), entered: make(chan struct{}, 8)}
	s := New(Deps{FrameGap: time.Millisecond})
	s.api = api
	frame := func(status string, decide bool) []byte {
		if decide {
			return []byte(`{"tasks":[{"id":410,"title":"演示","status":"` + status + `","displayState":"done","decide":true}]}`)
		}
		return []byte(`{"tasks":[{"id":410,"title":"演示","status":"` + status + `","displayState":"working"}]}`)
	}
	done := make(chan struct{})
	go func() {
		s.HandleFrame(context.Background(), "tasks", frame("idle", true))
		// The frames after the first come while its read is held: a read not
		// yet begun answers every frame before it.
		<-api.entered
		s.HandleFrame(context.Background(), "tasks", frame("running", false))
		s.HandleFrame(context.Background(), "tasks", frame("running", false))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		close(api.gate)
		t.Fatal("frames waited on a slow read")
	}
	if tasks := s.Snapshot().Tasks; len(tasks) != 1 || tasks[0].Status != "running" || tasks[0].Decide {
		t.Fatalf("list %+v", tasks)
	}
	close(api.gate)
	s.frames.work.Wait()
	if api.review.todoGets != 2 {
		t.Fatalf("open items read %d times, want 2", api.review.todoGets)
	}
}

// gatedPending answers each read of the pending list with what it held when
// asked, once its own gate is let go, as reads crossing a slow tunnel do.
type gatedPending struct {
	*fakeAPI
	gates chan chan struct{}
}

func (f *gatedPending) Pending(ctx context.Context) (heyaapi.PendingList, error) {
	list, err := f.fakeAPI.Pending(ctx)
	gate := make(chan struct{})
	f.gates <- gate
	<-gate
	return list, err
}

// An older read of the pending list that comes back last does not bring back
// a card a newer read has gone without (codex-sol 评审).
func TestOlderPendingReadDoesNotWin(t *testing.T) {
	card := heyaapi.PendingItem{Target: "approval", ID: "0123456789abcdef0123456789abcdef", CreatedAt: 1000, EventID: 7,
		Approval: &heyaapi.Approval{ID: "0123456789abcdef0123456789abcdef", Tool: "Bash", Summary: "运行测试"}}
	api := &gatedPending{fakeAPI: &fakeAPI{pending: []heyaapi.PendingItem{card}}, gates: make(chan chan struct{})}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	olderDone := make(chan struct{})
	go func() { s.RefreshPending(ctx); close(olderDone) }()
	older := <-api.gates
	api.fakeAPI.mu.Lock()
	api.fakeAPI.pending = nil
	api.fakeAPI.mu.Unlock()
	done := make(chan struct{})
	go func() { s.RefreshPending(ctx); close(done) }()
	close(<-api.gates)
	<-done
	close(older)
	<-olderDone
	if got := s.Snapshot().Pending; len(got) != 0 {
		t.Fatalf("an older read brought back %+v", got)
	}
}

// gatedTask holds each read of a task until its gate is let go, and counts
// the reads made with a live context.
type gatedTask struct {
	*fakeAPI
	gates chan chan struct{}
}

func (f *gatedTask) Task(ctx context.Context, id int64) (heyaapi.TaskDetail, error) {
	gate := make(chan struct{})
	f.gates <- gate
	<-gate
	if ctx.Err() != nil {
		return heyaapi.TaskDetail{}, ctx.Err()
	}
	return f.fakeAPI.Task(ctx, id)
}

// A read asked on a new connection while the old one's still runs is made,
// though the old connection ended meanwhile (codex-sol 评审).
func TestNewConnectionsReadOutlivesTheOld(t *testing.T) {
	api := &gatedTask{fakeAPI: &fakeAPI{}, gates: make(chan chan struct{}, 4)}
	s := New(Deps{FrameGap: time.Millisecond})
	s.api = api
	s.mu.Lock()
	s.taskID = 410
	s.mu.Unlock()
	old, cancel := context.WithCancel(context.Background())
	s.refreshOff(old, "task", s.refreshOpenTask)
	first := <-api.gates
	s.refreshOff(context.Background(), "task", s.refreshOpenTask)
	cancel()
	close(first)
	select {
	case second := <-api.gates:
		close(second)
	case <-time.After(2 * time.Second):
		t.Fatal("the new connection's read was dropped with the old one")
	}
	s.frames.work.Wait()
	api.fakeAPI.mu.Lock()
	defer api.fakeAPI.mu.Unlock()
	if len(api.fakeAPI.taskGets) != 1 {
		t.Fatalf("live reads %v, want one", api.fakeAPI.taskGets)
	}
}

// Frames that keep coming while heya answers at once ask one read each gap,
// not one each: a heya that sent hundreds of pending frames a second had this
// Mac read the list as often, which used up the request numbers every device
// shares.
func TestFramesInAStormReadOncePerGap(t *testing.T) {
	api := &fakeAPI{}
	s := New(Deps{FrameGap: 200 * time.Millisecond})
	s.api = api
	ctx := context.Background()
	until := time.Now().Add(300 * time.Millisecond)
	for n := 1; time.Now().Before(until); n++ {
		s.HandleFrame(ctx, "pending", []byte(`{"count":`+strconv.Itoa(n)+`}`))
		time.Sleep(100 * time.Microsecond)
	}
	s.frames.work.Wait()
	api.mu.Lock()
	defer api.mu.Unlock()
	// At once, then after each gap that began inside the storm.
	if api.pendingGet < 2 || api.pendingGet > 3 {
		t.Fatalf("pending list read %d times in a 300 ms storm with a 200 ms gap, want 2 or 3", api.pendingGet)
	}
}

// A read heya refuses as busy is asked again by itself, each time after a
// longer wait, and no more than busyReads times: asking at once is what
// keeps heya busy.
func TestBusyReadWaitsLongerAndGivesUp(t *testing.T) {
	api := &fakeAPI{pendingErr: &heyaapi.Error{Status: 503, Code: "busy"}}
	s := New(Deps{FrameGap: 5 * time.Millisecond})
	s.api = api
	started := time.Now()
	s.HandleFrame(context.Background(), "pending", []byte(`{"count":1}`))
	s.frames.work.Wait()
	took := time.Since(started)
	api.mu.Lock()
	reads := api.pendingGet
	api.pendingErr = nil
	api.mu.Unlock()
	if reads != 1+busyReads {
		t.Fatalf("a busy heya was read %d times, want %d", reads, 1+busyReads)
	}
	// Waits of 2, 4, 8 and 8 gaps come before the reads asked again.
	if took < 22*5*time.Millisecond {
		t.Fatalf("the reads asked again took %v, want the waits to grow", took)
	}
	// The next frame reads again, and what it reads is kept.
	s.HandleFrame(context.Background(), "pending", []byte(`{"count":2}`))
	s.frames.work.Wait()
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.pendingGet != reads+1 {
		t.Fatalf("after the busy reads a frame read %d times, want 1", api.pendingGet-reads)
	}
}

// A connection that ended while its busy read waited leaves no count behind:
// the next connection's refused read is asked again as often as any (codex 评审).
func TestBusyCountEndsWithItsConnection(t *testing.T) {
	api := &fakeAPI{pendingErr: &heyaapi.Error{Status: 503, Code: "busy"}}
	s := New(Deps{FrameGap: 5 * time.Millisecond})
	s.api = api
	old, cancel := context.WithCancel(context.Background())
	s.HandleFrame(old, "pending", []byte(`{"count":1}`))
	reads := func() int { api.mu.Lock(); defer api.mu.Unlock(); return api.pendingGet }
	for reads() < busyReads {
		time.Sleep(time.Millisecond)
	}
	cancel()
	s.frames.work.Wait()
	before := reads()
	s.HandleFrame(context.Background(), "pending", []byte(`{"count":2}`))
	s.frames.work.Wait()
	if got := reads() - before; got != 1+busyReads {
		t.Fatalf("the new connection's busy read was made %d times, want %d", got, 1+busyReads)
	}
}
