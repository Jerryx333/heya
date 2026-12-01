package appstate

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// scriptAPI answers each read with the next step: an error or a list of that label, a held step waiting for its gate.
type scriptAPI struct {
	*fakeAPI
	mu    sync.Mutex
	steps []scriptStep
	reads int
}
type scriptStep struct {
	label string
	err   error
	login string
	gate  chan struct{}
}

func (f *scriptAPI) Accounts(context.Context) (heyaapi.AccountsResponse, error) {
	f.mu.Lock()
	step := scriptStep{label: "last"}
	if f.reads < len(f.steps) {
		step = f.steps[f.reads]
	}
	f.reads++
	f.mu.Unlock()
	if step.gate != nil {
		<-step.gate
	}
	if step.err != nil {
		return heyaapi.AccountsResponse{}, step.err
	}
	list := heyaapi.AccountsResponse{Configured: true, Accounts: []heyaapi.Account{{Name: step.label}}}
	if step.login != "" {
		list.Login = &heyaapi.AccountLogin{Name: "chatgpt", State: step.login}
	}
	return list, nil
}
func (f *scriptAPI) AddAccount(context.Context, heyaapi.NewAccount) (string, error) { return "", nil }
func (f *scriptAPI) AccountAction(context.Context, string, string) error           { return nil }
func (f *scriptAPI) RenameAccount(context.Context, string, string) error           { return nil }
func (f *scriptAPI) InstallDispatch(context.Context) error                         { return nil }
func (f *scriptAPI) count() int                                                    { f.mu.Lock(); defer f.mu.Unlock(); return f.reads }

func waitAccounts(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(2 * time.Second); !ok(); time.Sleep(2 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("waited for " + what)
		}
	}
}

// Review: an older read that answers late — a failure or an older list — never replaces a newer list.
func TestAccountsLateAnswerDoesNotWin(t *testing.T) {
	for _, late := range []scriptStep{{err: errors.New("timeout")}, {label: "old"}} {
		gate := make(chan struct{})
		late.gate = gate
		api := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{late, {label: "new"}}}
		s := newTestState(t, api)
		ctx := context.Background()
		done := make(chan struct{})
		go func() { s.RefreshAccounts(ctx); close(done) }() // A: held
		waitAccounts(t, "A asked", func() bool { return api.count() == 1 })
		s.RefreshAccounts(ctx) // B: answers at once
		close(gate)
		<-done
		view := s.AccountsView()
		if view.List == nil || view.List.Accounts[0].Name != "new" || view.ReadFailed || view.Reading {
			t.Fatalf("late %+v: list=%v failed=%v reading=%v", late, view.List, view.ReadFailed, view.Reading)
		}
	}
}

// Review: 重试 while a read is under way starts no second one.
func TestAccountsRetryWhileReading(t *testing.T) {
	gate := make(chan struct{})
	api := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{{label: "one", gate: gate}}}
	s := newTestState(t, api)
	ctx := context.Background()
	done := make(chan struct{})
	go func() { s.RetryAccounts(ctx); close(done) }()
	waitAccounts(t, "first read", func() bool { return api.count() == 1 && s.AccountsView().Reading })
	s.RetryAccounts(ctx)
	s.RetryAccounts(ctx)
	if n := api.count(); n != 1 {
		t.Fatalf("重试 while reading started more reads: %d", n)
	}
	close(gate)
	<-done
	if s.AccountsView().Reading {
		t.Fatal("still reading")
	}
	s.RetryAccounts(ctx)
	if n := api.count(); n != 2 {
		t.Fatalf("重试 after it ended reads again: %d", n)
	}
}

// Review: a sign-in's watch that takes a list clears 「可能不是最新」 too. The watch's first read is held while a
// page read fails (ReadFailed); then the watch's next read takes a list and nothing else reads.
func TestAccountsWatchClearsReadFailed(t *testing.T) {
	was := accountPoll
	accountPoll = 5 * time.Millisecond
	t.Cleanup(func() { accountPoll = was })
	gate := make(chan struct{})
	api := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{
		{label: "a", login: "running"},             // the page's read: a sign-in going on, the watch starts
		{label: "b", login: "running", gate: gate}, // the watch's first read, held
		{err: errors.New("timeout")},               // the page reads again and fails
		{label: "c"},                               // the watch's next read: over
	}}
	s := newTestState(t, api)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.RefreshAccounts(ctx)
	waitAccounts(t, "the watch reads", func() bool { return api.count() == 2 })
	s.RefreshAccounts(ctx)
	if !s.AccountsView().ReadFailed {
		t.Fatal("the failed read is noted")
	}
	close(gate)
	waitAccounts(t, "the watch takes a list", func() bool {
		v := s.AccountsView()
		return v.List != nil && v.List.Accounts[0].Name == "c"
	})
	if s.AccountsView().ReadFailed {
		t.Fatal("a list taken by the watch still says 可能不是最新")
	}
}

// Review: a read under way when the state is cleared (unpairing, another account) answers into nothing: it
// does not count itself out of the new state (reading would go below zero and 重试 would stop guarding) nor bring
// the old account's list back. Its context is still live here, as it can be.
func TestAccountsReadAcrossClear(t *testing.T) {
	for _, late := range []scriptStep{{label: "old"}, {err: errors.New("timeout")}} {
		gate := make(chan struct{})
		late.gate = gate
		hold := make(chan struct{})
		api := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{late, {label: "new", gate: hold}}}
		s := newTestState(t, api)
		ctx := context.Background()
		done := make(chan struct{})
		go func() { s.RefreshAccounts(ctx); close(done) }()
		waitAccounts(t, "the old read asked", func() bool { return api.count() == 1 })
		if err := s.Unpair(); err != nil {
			t.Fatal(err)
		}
		close(gate)
		<-done
		view := s.AccountsView()
		if view.List != nil || view.ReadFailed || view.Reading {
			t.Fatalf("late %+v after clearing: list=%v failed=%v reading=%v", late, view.List, view.ReadFailed, view.Reading)
		}
		s.mu.Lock()
		reading := s.accounts.reading
		s.mu.Unlock()
		if reading != 0 {
			t.Fatalf("reading count %d after the old read", reading)
		}
		// The guard still holds: a 重试 under way, a second one reads nothing.
		s.mu.Lock()
		s.api = api // paired again (the stand-in answers whoever asks)
		s.mu.Unlock()
		second := make(chan struct{})
		go func() { s.RetryAccounts(ctx); close(second) }()
		waitAccounts(t, "the new read", func() bool { return api.count() == 2 && s.AccountsView().Reading })
		s.RetryAccounts(ctx)
		if n := api.count(); n != 2 {
			t.Fatalf("重试 after clearing is not guarded: %d reads", n)
		}
		close(hold)
		<-second
	}
}

func repair(s *State, api API) {
	s.mu.Lock()
	s.api = api
	s.mu.Unlock()
}

func watching(s *State) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.accounts.watching
}

// Review: a sign-in's watch belongs to the generation it began in. Across unpairing and pairing again it
// reads nothing on the new connection — whether its read was under way (held) or it was waiting for the next round
// — and when it leaves it does not mark the new generation's watch as gone.
func TestAccountsWatchAcrossClear(t *testing.T) {
	was := accountPoll
	accountPoll = 20 * time.Millisecond // one value for the whole test: the old watches still read it
	t.Cleanup(func() { accountPoll = was })
	for _, held := range []bool{true, false} {
		gate := make(chan struct{})
		steps := []scriptStep{{label: "a", login: "running"}, {label: "b", login: "running"}}
		if held {
			steps[1].gate = gate
		} else {
			close(gate)
		}
		old := &scriptAPI{fakeAPI: &fakeAPI{}, steps: steps}
		s := newTestState(t, old)
		ctx, cancel := context.WithCancel(context.Background())
		s.RefreshAccounts(ctx)
		if held {
			waitAccounts(t, "the watch reads", func() bool { return old.count() == 2 })
		}
		if err := s.Unpair(); err != nil {
			t.Fatal(err)
		}
		hold := make(chan struct{})
		fresh := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{{label: "n", login: "running"}, {label: "n2", login: "running", gate: hold}}}
		repair(s, fresh)
		s.RefreshAccounts(ctx) // the new generation's sign-in: its own watch
		if !watching(s) {
			t.Fatal("the new generation watches its sign-in")
		}
		waitAccounts(t, "the new watch reads", func() bool { return fresh.count() == 2 })
		if held {
			close(gate) // the old watch's read answers into nothing and it leaves
		}
		time.Sleep(4 * accountPoll)
		if n := fresh.count(); n != 2 {
			t.Fatalf("held=%v: the old watch read the new connection: %d reads", held, n)
		}
		if !watching(s) {
			t.Fatalf("held=%v: the old watch, leaving, marked the new one gone", held)
		}
		if v := s.AccountsView(); v.List == nil || v.List.Accounts[0].Name != "n" {
			t.Fatalf("held=%v: list %v", held, v.List)
		}
		close(hold)
		cancel()
		// The new watch leaves on cancel (the old ones left above); wait, so nothing still reads accountPoll.
		waitAccounts(t, "the new watch leaves", func() bool { return !watching(s) })
	}
}

// Review: a change under way when the state is cleared writes nothing into the new state — not its error,
// not clearing a change the new generation has begun — and reads nothing on the new connection.
func TestAccountsChangeAcrossClear(t *testing.T) {
	old := &scriptAPI{fakeAPI: &fakeAPI{}}
	s := newTestState(t, old)
	ctx := context.Background()
	gate := make(chan struct{})
	done := make(chan struct{})
	go func() {
		s.ChangeAccount(ctx, "add:chatgpt", func(accountsAPI) error { <-gate; return errors.New("refused") })
		close(done)
	}()
	waitAccounts(t, "the change begins", func() bool { return s.AccountsView().Working == "add:chatgpt" })
	if err := s.Unpair(); err != nil {
		t.Fatal(err)
	}
	fresh := &scriptAPI{fakeAPI: &fakeAPI{}}
	repair(s, fresh)
	newGate := make(chan struct{})
	newDone := make(chan struct{})
	go func() {
		s.ChangeAccount(ctx, "rename:x", func(accountsAPI) error { <-newGate; return nil })
		close(newDone)
	}()
	waitAccounts(t, "the new change begins", func() bool { return s.AccountsView().Working == "rename:x" })
	close(gate)
	<-done
	if v := s.AccountsView(); v.Working != "rename:x" || v.Error != "" || fresh.count() != 0 || old.count() != 0 {
		t.Fatalf("the old change wrote into the new state: working=%q err=%q reads new=%d old=%d", v.Working, v.Error, fresh.count(), old.count())
	}
	close(newGate)
	<-newDone
}

// Review: the API, the generation and the read under way are taken together, so a clearing just before a
// read takes them (unpairing and pairing again, run from accountsBeforeTake) leaves it reading the new connection
// into the new generation — never the old connection's list into the new state. (Before, the API was taken first,
// on its own, and the generation after: the old API answered into the new generation.)
func TestAccountsClearBeforeRead(t *testing.T) {
	old := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{{label: "old"}}}
	fresh := &scriptAPI{fakeAPI: &fakeAPI{}, steps: []scriptStep{{label: "new"}}}
	s := newTestState(t, old)
	once := false
	accountsBeforeTake = func() {
		if !once {
			once = true
			_ = s.Unpair()
			repair(s, fresh)
		}
	}
	t.Cleanup(func() { accountsBeforeTake = nil })
	s.RefreshAccounts(context.Background())
	v := s.AccountsView()
	if old.count() != 0 || v.List == nil || v.List.Accounts[0].Name != "new" || v.Reading {
		t.Fatalf("old reads %d, list %v, reading %v", old.count(), v.List, v.Reading)
	}
}
