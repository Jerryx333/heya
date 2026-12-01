package appstate

import (
	"context"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
)

// Try every legacy member; a failed member must remain visible on its provider row.
func (s *State) SetLegacyProviderDisabled(ctx context.Context, id string, names []string, change heyaapi.AgentsChange, disabled bool) {
	s.mu.Lock()
	if s.providers.Working != "" {
		s.mu.Unlock()
		return
	}
	s.providers.Working, s.providers.Failed, s.providers.FailedID = id, "", ""
	s.mu.Unlock()
	s.changed()
	var failures []string
	if len(change.Pauses) > 0 && !s.ChangeAgents(ctx, change) {
		failures = append(failures, s.AgentsView().Error)
		if failures[0] == "" {
			failures[0] = describeProvider(nil)
		}
	}
	action := "enable"
	if disabled {
		action = "disable"
	}
	api, ok := s.currentAPI().(accountsAPI)
	for _, name := range names {
		if !ok {
			failures = append(failures, name+": "+describeProvider(nil))
			continue
		}
		if err := api.AccountAction(ctx, name, action); err != nil {
			failures = append(failures, name+": "+describeAccount(err))
		}
	}
	s.mu.Lock()
	s.providers.Working = ""
	if len(failures) > 0 {
		s.providers.FailedID, s.providers.Failed = id, strings.Join(failures, " · ")
	}
	s.mu.Unlock()
	s.changed()
	s.RefreshProviders(ctx)
	s.RefreshAccounts(ctx)
	s.RefreshTeam(ctx)
	s.RefreshAgents(ctx)
}
