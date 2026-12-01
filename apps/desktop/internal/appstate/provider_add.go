package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Settings → AI → 添加供应商 ( 第②b3步): the presets, the add (heya tests
// the key first and keeps nothing when the test fails) and the resulting accounts.
// The key goes from the dialog straight to heya; nothing here keeps or logs it.

type providerAddAPI interface {
	AIPresets(context.Context) ([]heyaapi.AIPresetGroup, error)
	AddAIProvider(context.Context, heyaapi.NewAIProvider) (heyaapi.AddedAIProvider, error)
}

var errNoProviderAdd = errors.New("provider add unavailable")

// AIPresets reads the presets to pick from.
func (s *State) AIPresets(ctx context.Context) ([]heyaapi.AIPresetGroup, error) {
	api, ok := s.currentAPI().(providerAddAPI)
	if !ok {
		return nil, errNoProviderAdd
	}
	return api.AIPresets(ctx)
}

// AddProvider adds a provider, then reads the list, the catalog and the
// Agent page again: its accounts are on them. A refusal comes back as it is
// (ProviderFailure says it for the person).
func (s *State) AddProvider(ctx context.Context, provider heyaapi.NewAIProvider) (heyaapi.AddedAIProvider, error) {
	api, ok := s.currentAPI().(providerAddAPI)
	if !ok {
		return heyaapi.AddedAIProvider{}, errNoProviderAdd
	}
	added, err := api.AddAIProvider(ctx, provider)
	if err != nil {
		var refusal *heyaapi.AccountError
		if errors.As(err, &refusal) {
			s.deps.Log.Info("provider not added", "code", refusal.Code)
		}
		return added, err
	}
	s.RefreshProviders(ctx)
	s.RefreshTeam(ctx)
	s.RefreshAgents(ctx)
	return added, nil
}

// ProviderFailure says a failed add or read for the person, when it is
// drawn: heya's code, its message (the key masked already) or ours when it
// gave none, and the provider already there for exists.
func ProviderFailure(err error) (code, message, existing string) {
	var refusal *heyaapi.AccountError
	if errors.As(err, &refusal) {
		code, existing = refusal.Code, refusal.Existing
	}
	if errors.Is(err, errNoProviderAdd) {
		return "", locales.AiProvidersFailed(), ""
	}
	return code, describeProvider(err), existing
}
