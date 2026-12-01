package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

type teamAPI interface {
	Team(context.Context) (heyaapi.Team, error)
	AIs(context.Context) (heyaapi.AIs, error)
	ChangeTeam(context.Context, string, string, map[string]any) error
	DraftTeamRule(context.Context, string) (heyaapi.RuleDraft, error)
}
type TeamView struct {
	Policy *heyaapi.Team
	AIs    *heyaapi.AIs
	Busy   bool
	Error  string
	// seatFrame: the last seat-status frame; the team is read again only on a change.
	seatFrame string
	// settingsRev: the last settings frame's count; another one means
	// a setting changed elsewhere.
	settingsRev int64
	readFailed  bool
}

func (s *State) RefreshTeam(ctx context.Context) {
	defer s.RefreshAgentsIfOpen(ctx)
	api, ok := s.currentAPI().(teamAPI)
	if !ok {
		return
	}
	s.teamRead.Lock()
	defer s.teamRead.Unlock()
	policy, err := api.Team(ctx)
	ais, aiErr := api.AIs(ctx)
	if ctx.Err() != nil {
		return
	}
	s.mu.Lock()
	if err == nil && aiErr == nil && s.team.readFailed {
		s.team.Error, s.team.readFailed = "", false
	}
	if err == nil {
		s.team.Policy = &policy
	}
	if aiErr == nil {
		s.team.AIs = &ais
	}
	if (err != nil || aiErr != nil) && s.team.Error == "" {
		s.team.Error, s.team.readFailed = locales.Message("teamReadFailed"), true
	}
	s.mu.Unlock()
	s.changed()
}
func teamError(err error) string {
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 409 {
		if failure.Code == "source-paused" {
			return locales.TeamSourcePaused()
		}
		return locales.TeamRevisionChanged()
	}
	if errors.As(err, &failure) && failure.Status == 400 && failure.Code == "seats" {
		return locales.TeamIncapableAI()
	}
	return locales.TeamSaveFailed()
}
func (s *State) ChangeTeam(ctx context.Context, method, path string, body map[string]any) bool {
	api, ok := s.currentAPI().(teamAPI)
	if !ok {
		return false
	}
	s.mu.Lock()
	if s.team.Busy {
		s.mu.Unlock()
		return false
	}
	s.team.Busy, s.team.Error, s.team.readFailed = true, "", false
	s.mu.Unlock()
	s.changed()
	err := api.ChangeTeam(ctx, method, path, body)
	if err != nil {
		s.mu.Lock()
		s.team.Error = keepError("team", err)
		s.mu.Unlock()
	}
	// Keep the mutation gate until the server's current revisions are published.
	s.RefreshTeam(ctx)
	s.RefreshSeatStatus(ctx)
	s.RefreshSeats(ctx)
	s.mu.Lock()
	s.team.Busy = false
	s.mu.Unlock()
	s.changed()
	return err == nil
}
func (s *State) DraftTeamRule(ctx context.Context, text string) (heyaapi.RuleDraft, error) {
	api, ok := s.currentAPI().(teamAPI)
	if !ok {
		return heyaapi.RuleDraft{}, errors.New(locales.TeamAIUnavailable())
	}
	return api.DraftTeamRule(ctx, text)
}
