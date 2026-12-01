package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"sync"
)

type agentsAPI interface {
	Agents(context.Context) (heyaapi.AgentsPage, error)
	ChangeAgents(context.Context, heyaapi.AgentsChange) (heyaapi.AgentsPage, error)
}
type AgentsView struct {
	Page         *heyaapi.AgentsPage
	Busy         bool
	Old          bool
	Conflict     bool
	Error        string
	backendError bool
}
type agentsState struct {
	agents       AgentsView
	agentsRead   sync.Mutex
	agentsOpened bool
	// The 供应商 segment of the same AI page, providers.go.
	providersState
}

func (s *State) AgentsView() AgentsView {
	s.mu.Lock()
	defer s.mu.Unlock()
	view := s.agents
	if !view.backendError {
		view.Error = localized(view.Error)
	}
	return view
}
func (s *State) RefreshAgentsIfOpen(ctx context.Context) {
	s.mu.Lock()
	opened := s.agentsOpened
	s.mu.Unlock()
	if opened {
		s.RefreshAgents(ctx)
	}
}
func (s *State) RefreshAgents(ctx context.Context) {
	api, ok := s.currentAPI().(agentsAPI)
	if !ok {
		return
	}
	s.agentsRead.Lock()
	defer s.agentsRead.Unlock()
	s.mu.Lock()
	s.agentsOpened = true
	s.mu.Unlock()
	// A fresh read is the page as it is now: the conflict notice of an earlier save
	// has done its job (as on the iPhone's load).
	if s.readAgents(ctx, api) {
		s.mu.Lock()
		s.agents.Conflict = false
		s.mu.Unlock()
		s.changed()
	}
}

// Caller holds agentsRead through both a write and any conflict refresh.
func (s *State) readAgents(ctx context.Context, api agentsAPI) bool {
	page, err := api.Agents(ctx)
	if ctx.Err() != nil {
		return false
	}
	s.mu.Lock()
	if err == nil {
		s.agents.Page, s.agents.Old, s.agents.Error = &page, false, ""
		s.agents.backendError = false
	} else {
		var failure *heyaapi.Error
		s.agents.Old = errors.As(err, &failure) && failure.Status == 404
		s.agents.backendError = false
		s.agents.Error = locales.Message("agentsReadFailed")
		if s.agents.Old {
			s.agents.Page, s.agents.Error = nil, ""
		}
	}
	s.mu.Unlock()
	s.changed()
	return err == nil
}
func (s *State) ChangeAgents(ctx context.Context, change heyaapi.AgentsChange) bool {
	api, ok := s.currentAPI().(agentsAPI)
	if !ok {
		return false
	}
	return s.writeAgents(ctx, api, len(change.Pauses) > 0, func() (heyaapi.AgentsPage, error) {
		return api.ChangeAgents(ctx, change)
	})
}

func (s *State) AnswerCheckSuggestion(ctx context.Context, rev string, pick heyaapi.AgentPick, accept bool) {
	api, ok := s.currentAPI().(interface {
		agentsAPI
		AnswerCheckSuggestion(context.Context, string, heyaapi.AgentPick, bool) (heyaapi.AgentsPage, error)
	})
	if !ok {
		return
	}
	if s.writeAgents(ctx, api, false, func() (heyaapi.AgentsPage, error) {
		return api.AnswerCheckSuggestion(ctx, rev, pick, accept)
	}) && accept {
		s.RefreshTeam(ctx)
	}
}

func (s *State) writeAgents(ctx context.Context, api agentsAPI, refreshSeats bool, write func() (heyaapi.AgentsPage, error)) bool {
	s.mu.Lock()
	if s.agents.Busy {
		s.mu.Unlock()
		return false
	}
	s.agents.Busy, s.agents.Conflict, s.agents.Error = true, false, ""
	s.agents.backendError = false
	s.mu.Unlock()
	s.changed()
	s.agentsRead.Lock()
	defer s.agentsRead.Unlock()
	page, err := write()
	if ctx.Err() == nil {
		var failure *heyaapi.Error
		if errors.As(err, &failure) && failure.Status == 409 {
			refreshed := s.readAgents(ctx, api)
			s.mu.Lock()
			s.agents.Conflict = refreshed
			s.mu.Unlock()
		} else {
			s.mu.Lock()
			switch {
			case err == nil:
				s.agents.Page, s.agents.Old = &page, false
			case errors.As(err, &failure) && (failure.Status == 400 || failure.Status == 422):
				s.agents.backendError = true
				s.agents.Error = failure.Code // Contract: show the backend's error verbatim.
			default:
				s.agents.Error = locales.Message("agentsSaveFailed")
			}
			s.mu.Unlock()
		}
	}
	// A tool or account pause stops its source's seats, so read the seat status
	// again: the page, the model menus and the dispatch chips show it now, as
	// they did when the old source page wrote its pause.
	if err == nil && refreshSeats {
		s.RefreshSeatStatus(ctx)
	}
	s.mu.Lock()
	s.agents.Busy = false
	s.mu.Unlock()
	s.changed()
	return err == nil
}
