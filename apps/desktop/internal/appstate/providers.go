package appstate

import (
	"context"
	"errors"
	"sync"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Settings → AI's 供应商 segment: Heya's providers and migration failures,
// read when Settings opens, when the segment is chosen and after a change.

type providersAPI interface {
	AIProviders(context.Context) (heyaapi.AIProviders, error)
	SetAIProviderDisabled(ctx context.Context, id string, disabled bool) error
}

type providersState struct {
	providers     ProvidersView
	providersRead sync.Mutex
}

// ProvidersView is what the segment shows. List is nil before
// the first read and after a read of them failed; ReadError says the list
// could not be read. Working is the provider being turned on or off;
// Failed and FailedID the last change that did not happen, and which.
type ProvidersView struct {
	List      *heyaapi.AIProviders
	ReadError string
	Working   string
	Failed    string
	FailedID  string
}

func (s *State) ProvidersView() ProvidersView {
	s.mu.Lock()
	defer s.mu.Unlock()
	view := s.providers
	view.ReadError, view.Failed = localized(view.ReadError), localized(view.Failed)
	return view
}

// RefreshProviders carries the entire list, including sync and elsewhere, unchanged.
// Optional fields remain empty when connected to an older backend.
func (s *State) RefreshProviders(ctx context.Context) {
	api, ok := s.currentAPI().(providersAPI)
	if !ok {
		return
	}
	s.providersRead.Lock()
	defer s.providersRead.Unlock()
	list, err := api.AIProviders(ctx)
	if ctx.Err() != nil {
		return
	}
	s.mu.Lock()
	if err == nil {
		s.providers.List, s.providers.ReadError = &list, ""
	} else {
		s.providers.List, s.providers.ReadError = nil, keepError("describeProvider", err)
	}
	s.mu.Unlock()
	s.changed()
}

// SetProviderDisabled turns a provider off or on, then reads the list, the
// accounts and the Agent page again: its accounts are paused with it.
func (s *State) SetProviderDisabled(ctx context.Context, id string, disabled bool) {
	api, ok := s.currentAPI().(providersAPI)
	if !ok {
		return
	}
	s.mu.Lock()
	if s.providers.Working != "" {
		s.mu.Unlock()
		return
	}
	s.providers.Working, s.providers.Failed, s.providers.FailedID = id, "", ""
	s.mu.Unlock()
	s.changed()
	err := api.SetAIProviderDisabled(ctx, id, disabled)
	s.mu.Lock()
	s.providers.Working = ""
	if err != nil {
		s.providers.Failed, s.providers.FailedID = keepError("describeProvider", err), id
	}
	s.mu.Unlock()
	s.changed()
	s.RefreshProviders(ctx)
	s.RefreshTeam(ctx)
}

// describeProvider says why a provider read or change did not happen: heya's
// own message when it gave one (「在用中」 names who uses it).
func describeProvider(err error) string {
	var refusal *heyaapi.AccountError
	if errors.As(err, &refusal) && refusal.Message != "" {
		return refusal.Message
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Code == "local-only" {
		return locales.AccountsHostOnly()
	}
	return locales.AiProvidersFailed()
}

// RetryProviderMigration refreshes the banner, accounts and Agent choices after retry.
func (s *State) RetryProviderMigration(ctx context.Context) {
	api, ok := s.currentAPI().(interface{ MigrateAIProviders(context.Context) error })
	if !ok {
		return
	}
	s.mu.Lock()
	if s.providers.Working != "" {
		s.mu.Unlock()
		return
	}
	s.providers.Working, s.providers.Failed, s.providers.FailedID = "migration", "", ""
	s.mu.Unlock()
	s.changed()
	err := api.MigrateAIProviders(ctx)
	s.mu.Lock()
	s.providers.Working = ""
	if err != nil {
		s.providers.Failed, s.providers.FailedID = keepError("describeProvider", err), "migration"
	}
	s.mu.Unlock()
	s.RefreshProviders(ctx)
	s.RefreshTeam(ctx)
	s.RefreshAgents(ctx)
	s.changed()
}

// RetryProviderSync keeps the row busy until the retry and refreshed views finish.
func (s *State) RetryProviderSync(ctx context.Context, id string) {
	api, ok := s.currentAPI().(interface {
		RetryAIProviderSync(context.Context, string) (heyaapi.ProviderSync, error)
	})
	if ok {
		s.providerSyncAction(ctx, id, api.RetryAIProviderSync)
	}
}

func (s *State) ResolveProviderSync(ctx context.Context, id string, keep bool) {
	api, ok := s.currentAPI().(interface {
		ResolveAIProviderSync(context.Context, string, bool) (heyaapi.ProviderSync, error)
	})
	if ok {
		s.providerSyncAction(ctx, id, func(ctx context.Context, id string) (heyaapi.ProviderSync, error) {
			return api.ResolveAIProviderSync(ctx, id, keep)
		})
	}
}

func (s *State) providerSyncAction(ctx context.Context, id string, action func(context.Context, string) (heyaapi.ProviderSync, error)) {
	if id == "" {
		return
	}
	s.mu.Lock()
	if s.providers.Working != "" {
		s.mu.Unlock()
		return
	}
	s.providers.Working, s.providers.Failed, s.providers.FailedID = id, "", ""
	s.mu.Unlock()
	s.changed()
	sync, err := action(ctx, id)
	s.mu.Lock()
	if err != nil {
		s.providers.Failed, s.providers.FailedID = keepError("describeProvider", err), id
	} else if s.providers.List != nil {
		list := *s.providers.List
		list.Sync = sync
		s.providers.List = &list
	}
	s.mu.Unlock()
	s.RefreshProviders(ctx)
	s.RefreshTeam(ctx)
	s.RefreshAgents(ctx)
	s.mu.Lock()
	s.providers.Working = ""
	s.mu.Unlock()
	s.changed()
}
