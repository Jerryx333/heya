package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
)

// A magpie provider's details ( 第②b4步): a new key, the model list
// fetched again, which Agents use it, and removing it. A refusal comes back
// as it is (ProviderFailure says it for the person); the log gets heya's code
// only. The key goes straight to heya: nothing here keeps or logs it.

type providerDetailAPI interface {
	ChangeAIProviderKey(ctx context.Context, id, key string) error
	RefreshAIProviderModels(ctx context.Context, id string) ([]string, error)
	SetAIProviderAgents(ctx context.Context, id string, agents []string) error
	DeleteAIProvider(ctx context.Context, id string) error
}

func (s *State) providerDetailAPI() (providerDetailAPI, error) {
	api, ok := s.currentAPI().(providerDetailAPI)
	if !ok {
		return nil, errNoProviderAdd
	}
	return api, nil
}

func (s *State) logRefusal(what string, err error) {
	var refusal *heyaapi.AccountError
	if errors.As(err, &refusal) {
		s.deps.Log.Info(what, "code", refusal.Code)
	}
}

// ChangeProviderKey gives the provider a new key, then reads the list again
// (its masked key changed). heya tries the key first: when it fails, nothing
// changed.
func (s *State) ChangeProviderKey(ctx context.Context, id, key string) error {
	api, err := s.providerDetailAPI()
	if err != nil {
		return err
	}
	if err := api.ChangeAIProviderKey(ctx, id, key); err != nil {
		s.logRefusal("provider key not changed", err)
		return err
	}
	s.RefreshProviders(ctx)
	return nil
}

// RefreshProviderModels has magpie fetch the provider's models again.
func (s *State) RefreshProviderModels(ctx context.Context, id string) ([]string, error) {
	api, err := s.providerDetailAPI()
	if err != nil {
		return nil, err
	}
	models, err := api.RefreshAIProviderModels(ctx, id)
	if err != nil {
		s.logRefusal("provider models not fetched", err)
	}
	return models, err
}

// SetProviderAgents says which Agents use the provider, then reads the list,
// the catalog and the Agent page again: accounts came or went. Read again
// after a refusal too, so the page shows what is so.
func (s *State) SetProviderAgents(ctx context.Context, id string, agents []string) error {
	api, err := s.providerDetailAPI()
	if err != nil {
		return err
	}
	err = api.SetAIProviderAgents(ctx, id, agents)
	if err != nil {
		s.logRefusal("provider agents not changed", err)
	}
	s.RefreshProviders(ctx)
	if err == nil {
		s.RefreshTeam(ctx)
		s.RefreshAgents(ctx)
	}
	return err
}

// DeleteProvider removes the provider from Heya and magpie, then reads the
// list, the catalog and the Agent page again.
func (s *State) DeleteProvider(ctx context.Context, id string) error {
	api, err := s.providerDetailAPI()
	if err != nil {
		return err
	}
	if err := api.DeleteAIProvider(ctx, id); err != nil {
		s.logRefusal("provider not deleted", err)
		return err
	}
	s.RefreshProviders(ctx)
	s.RefreshTeam(ctx)
	s.RefreshAgents(ctx)
	return nil
}
