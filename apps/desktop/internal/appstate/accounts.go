package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// Settings' AI 账号 page (decided /): the accounts of this Mac
// as heya lists them, one change at a time. A ChatGPT sign-in goes on in the
// browser after heya answered; whenever a read finds one going on, the page is
// read again every 2 s until it is over (one watcher at a time).

type accountsAPI interface {
	Accounts(ctx context.Context) (heyaapi.AccountsResponse, error)
	AddAccount(ctx context.Context, account heyaapi.NewAccount) (string, error)
	AccountAction(ctx context.Context, name, action string) error
	RenameAccount(ctx context.Context, name, label string) error
	InstallDispatch(ctx context.Context) error
}

// running: a sign-in or the dispatch component's download is going on.
func running(list heyaapi.AccountsResponse) bool {
	return list.Login != nil && list.Login.State == "running" || list.Dispatch != nil && list.Dispatch.State == "running"
}

type accountsState struct {
	list    *heyaapi.AccountsResponse
	working string // what is being changed, "" when nothing
	err     string
	// watching: a watchLogin is reading the list while a sign-in goes on.
	watching bool
	// readFailed: the last read did not answer (the list, if any, is an older one).
	readFailed bool
	// seq numbers each read as it starts; applied is the newest one taken. An answer older than that is dropped, so
	// a late failure or an older list never replaces a newer one. reading counts the reads under way.
	seq, applied uint64
	reading      int
	// gen goes up each time the state is cleared (unpairing, another account): a read begun before
	// that neither counts itself out nor writes its list into the new state.
	gen uint64
}

// AccountsView is what the page shows: the list (nil before the first
// read), what is being changed, and why the last change did not happen.
type AccountsView struct {
	List    *heyaapi.AccountsResponse
	Working string
	Error   string
	// ReadFailed: the last read did not answer; List, when there is one, is from before.
	ReadFailed bool
	// Reading: a read is under way.
	Reading bool
}

func (s *State) AccountsView() AccountsView {
	s.mu.Lock()
	defer s.mu.Unlock()
	return AccountsView{List: s.accounts.list, Working: s.accounts.working, Error: localized(s.accounts.err), ReadFailed: s.accounts.readFailed, Reading: s.accounts.reading > 0}
}

// accountsAPINow is currentAPI for a caller already holding s.mu, so it takes the API together with the generation it
// belongs to (currentAPI's rules). Everything here that asks heya and then writes the answer takes both together,
// so a clearing in between (unpairing, another account) is seen when the answer comes.
func (s *State) accountsAPINow() (accountsAPI, bool) {
	if s.apiIncompatible {
		return nil, false
	}
	api, ok := s.api.(accountsAPI)
	return api, ok
}

// accountsBeforeTake is nil except in a test: it runs just before a read takes the API and the generation, where a
// clearing can fall.
var accountsBeforeTake func()

// readAccounts reads the list once, numbered; failed says whether a failure is recorded (a sign-in's watch only
// skips one). only: start no read while one is under way. want, when given, is the generation the reader belongs
// to: a reader of an older one reads nothing. The API, the generation and the read under way are taken under one
// lock. It returns the list taken (nil when the answer was a failure, older than one already taken, or from before
// a clearing), the generation, and whether a read was made at all.
func (s *State) readAccounts(ctx context.Context, failed, only bool, want *uint64) (*heyaapi.AccountsResponse, uint64, bool) {
	if accountsBeforeTake != nil {
		accountsBeforeTake()
	}
	s.mu.Lock()
	gen := s.accounts.gen
	api, ok := s.accountsAPINow()
	if !ok || only && s.accounts.reading > 0 || want != nil && *want != gen {
		s.mu.Unlock()
		return nil, gen, false
	}
	s.accounts.seq++
	n := s.accounts.seq
	s.accounts.reading++
	s.mu.Unlock()
	s.changed()
	list, err := api.Accounts(ctx)
	s.mu.Lock()
	if s.accounts.gen != gen {
		s.mu.Unlock()
		return nil, gen, false
	}
	s.accounts.reading--
	fresh := n > s.accounts.applied && ctx.Err() == nil && (err == nil || failed)
	if fresh {
		s.accounts.applied = n
		if err != nil {
			s.accounts.readFailed = true
		} else {
			// Any list taken is the newest there is: no longer said to be out of date.
			s.accounts.list, s.accounts.readFailed = &list, false
		}
	}
	s.mu.Unlock()
	s.changed()
	if !fresh || err != nil {
		return nil, gen, true
	}
	return &list, gen, true
}

// RetryAccounts is RefreshAccounts for a 重试 button: nothing while a read is under way.
func (s *State) RetryAccounts(ctx context.Context) { s.refreshAccounts(ctx, true) }

// RefreshAccounts reads the list; a failure keeps what it had, and says the read failed (: a first read
// that fails would otherwise leave the page waiting for ever).
func (s *State) RefreshAccounts(ctx context.Context) { s.refreshAccounts(ctx, false) }

func (s *State) refreshAccounts(ctx context.Context, only bool) {
	got, gen, _ := s.readAccounts(ctx, true, only, nil)
	if got == nil {
		return
	}
	s.mu.Lock()
	// A sign-in going on (begun here, or before Heya opened): read again until it is over — in this generation
	// only (cleared meanwhile: the new one starts its own).
	watch := s.accounts.gen == gen && running(*got) && !s.accounts.watching
	s.accounts.watching = s.accounts.watching || watch
	s.mu.Unlock()
	s.changed()
	if watch {
		go s.watchLogin(ctx, gen)
	}
}

// accountPoll is how often a sign-in going on is looked at, and for how long.
var accountPoll, accountPollFor = 2 * time.Second, 11 * time.Minute

// watchLogin belongs to the generation it was started in: once the state is cleared it reads nothing more, and on
// leaving does not mark a newer generation's watch as gone.
func (s *State) watchLogin(ctx context.Context, gen uint64) {
	defer func() {
		s.mu.Lock()
		if s.accounts.gen == gen {
			s.accounts.watching = false
		}
		s.mu.Unlock()
	}()
	for deadline := time.Now().Add(accountPollFor); time.Now().Before(deadline); {
		select {
		case <-ctx.Done():
			return
		case <-time.After(accountPoll):
		}
		got, _, read := s.readAccounts(ctx, false, false, &gen)
		if !read {
			return // cleared, or no API to read
		}
		if got == nil {
			continue
		}
		if !running(*got) {
			s.RefreshTeam(ctx)
			return
		}
	}
}

// ChangeAccount runs one change ("add", or an action on name), then reads
// the list again, and keeps reading while a sign-in is going on. The API and the generation are taken with the
// working mark; a change that ends after a clearing writes nothing into the new state.
func (s *State) ChangeAccount(ctx context.Context, what string, call func(api accountsAPI) error) {
	s.mu.Lock()
	api, ok := s.accountsAPINow()
	if !ok || s.accounts.working != "" {
		s.mu.Unlock()
		return
	}
	gen := s.accounts.gen
	s.accounts.working, s.accounts.err = what, ""
	s.mu.Unlock()
	s.changed()
	err := call(api)
	s.mu.Lock()
	same := s.accounts.gen == gen
	if same {
		s.accounts.working = ""
		if err != nil {
			s.accounts.err = keepError("describeAccount", err)
		}
	}
	s.mu.Unlock()
	if !same {
		return
	}
	s.changed()
	s.RefreshAccounts(ctx)
	s.RefreshTeam(ctx)
}

// AddAccount adds one (heyaapi.NewAccount); AccountAction is login, disable,
// enable or remove.
func (s *State) AddAccount(ctx context.Context, account heyaapi.NewAccount) {
	operation := "add:" + account.Kind
	if account.Kind == "tool" {
		operation += ":" + account.Tool
	}
	s.ChangeAccount(ctx, operation, func(api accountsAPI) error {
		_, err := api.AddAccount(ctx, account)
		return err
	})
}

func (s *State) RenameAccount(ctx context.Context, name, label string) {
	s.ChangeAccount(ctx, "rename:"+name, func(api accountsAPI) error { return api.RenameAccount(ctx, name, label) })
}

// InstallDispatch starts the dispatch component's download.
func (s *State) InstallDispatch(ctx context.Context) {
	s.ChangeAccount(ctx, "dispatch", func(api accountsAPI) error { return api.InstallDispatch(ctx) })
}

func (s *State) AccountAction(ctx context.Context, name, action string) {
	s.ChangeAccount(ctx, action+":"+name, func(api accountsAPI) error { return api.AccountAction(ctx, name, action) })
}

// accountRefusals are heya's refusals in Settings' words; one not here shows
// heya's own message (a config heya cannot take says what is wrong).
var accountRefusals = map[string]func() string{
	"busy":         locales.AccountsLoginBusy,
	"claude-taken": locales.AccountsClaudeTaken,
	"in-use":       locales.AccountsSourceInUse,
	"not-found":    locales.AccountsSourceGone,
	"exists":       locales.AccountsSourceExists,
}

func describeAccount(err error) string {
	var refusal *heyaapi.AccountError
	if errors.As(err, &refusal) {
		if text, ok := accountRefusals[refusal.Code]; ok {
			return text()
		}
		if refusal.Message != "" {
			return refusal.Message
		}
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Code == "local-only" {
		return locales.AccountsHostOnly()
	}
	return locales.AccountsChangeFailed()
}
