package appstate

import (
	"context"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type loginAPI struct {
	*fakeAPI
	mu    sync.Mutex
	state string
	reads int
}

func (f *loginAPI) Accounts(context.Context) (heyaapi.AccountsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	return heyaapi.AccountsResponse{Configured: true, Accounts: []heyaapi.Account{}, Login: &heyaapi.AccountLogin{Name: "chatgpt", State: f.state}}, nil
}
func (f *loginAPI) AddAccount(context.Context, heyaapi.NewAccount) (string, error) { return "", nil }
func (f *loginAPI) AccountAction(context.Context, string, string) error           { return nil }
func (f *loginAPI) RenameAccount(context.Context, string, string) error           { return nil }
func (f *loginAPI) InstallDispatch(context.Context) error                         { return nil }

// A sign-in begun before the page opened (Heya restarted meanwhile) is
// followed too: any read that finds one going on reads again until it is
// over, with one watcher however often the page reads (codex-sol).
func TestAccountsFollowASignInGoingOn(t *testing.T) {
	was := accountPoll
	accountPoll = 10 * time.Millisecond
	t.Cleanup(func() { accountPoll = was })
	api := &loginAPI{fakeAPI: &fakeAPI{}, state: "running"}
	s := newTestState(t, api)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.RefreshAccounts(ctx)
	s.RefreshAccounts(ctx)
	time.Sleep(105 * time.Millisecond)
	api.mu.Lock()
	reads := api.reads
	api.state = "done"
	api.mu.Unlock()
	if reads > 17 { // one watcher: about 12
		t.Fatalf("more than one watcher: %d reads", reads)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		if list := s.AccountsView().List; list != nil && list.Login.State == "done" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the page still shows the sign-in going on")
		}
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(40 * time.Millisecond)
	api.mu.Lock()
	after := api.reads
	api.mu.Unlock()
	time.Sleep(40 * time.Millisecond)
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.reads != after {
		t.Fatal("still reading once the sign-in is over")
	}
}

type dispatchAPI struct{ loginAPI }

func (f *dispatchAPI) Accounts(context.Context) (heyaapi.AccountsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	return heyaapi.AccountsResponse{Configured: true, Accounts: []heyaapi.Account{}, Dispatch: &heyaapi.AccountDispatch{Needed: true, State: f.state}}, nil
}

// The dispatch component's download is followed as a sign-in is.
func TestAccountsFollowTheDispatchDownload(t *testing.T) {
	was := accountPoll
	accountPoll = 10 * time.Millisecond
	t.Cleanup(func() { accountPoll = was })
	api := &dispatchAPI{loginAPI{fakeAPI: &fakeAPI{}, state: "running"}}
	s := newTestState(t, api)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.InstallDispatch(ctx)
	time.Sleep(40 * time.Millisecond)
	api.mu.Lock()
	api.state = "idle"
	api.mu.Unlock()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if list := s.AccountsView().List; list != nil && list.Dispatch.State == "idle" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the page still shows the download going on")
		}
		time.Sleep(5 * time.Millisecond)
	}
}
