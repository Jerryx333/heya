package appstate

import (
	"context"
	"errors"
	"sync"

	"heya/apps/desktop/internal/heyaapi"
)

type skillsAPI interface {
	Skills(context.Context) (heyaapi.SkillsResponse, error)
	RefreshSkills(context.Context) (heyaapi.SkillsResponse, error)
	PlanSkill(context.Context, heyaapi.SkillPlanRequest) (heyaapi.SkillPlan, error)
	ApplySkill(context.Context, string, []string) (string, error)
	SetSkillEnabled(context.Context, string, bool) error
	RemoveSkill(context.Context, string) error
	BorrowSkill(context.Context, string) error
	UnborrowSkill(context.Context, string) error
}
type SkillsView struct {
	Loading, Busy bool
	List          *heyaapi.SkillsResponse
	Plan          *heyaapi.SkillPlan
	// Fixed error codes only, never a server's message. Error is of the last change the person
	// asked for and stays until the next one (a refresh in between must not erase it);
	// ReadError is of the last read.
	Error, ReadError string
}

// The skills page's data and its read lock; the view is published under State.mu.
type skillsState struct {
	skills     SkillsView
	skillsRead sync.Mutex
}

func skillError(err error) string {
	if err == nil {
		return ""
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) {
		switch failure.Code {
		case "invalid", "unsafe-path", "too-large", "signature", "integrity", "rollback", "network", "unknown-skill", "conflict", "needs-confirm", "plan-gone", "blocked", "unmanaged", "local-only", "busy", "incompatible", "builtin":
			return failure.Code
		}
		return "failed"
	}
	return "network"
}

// RefreshSkills reads the local list. RefreshSkillCatalog explicitly fetches the store.
func (s *State) RefreshSkills(ctx context.Context)       { s.readSkills(ctx, false) }
func (s *State) RefreshSkillCatalog(ctx context.Context) { s.readSkills(ctx, true) }
func (s *State) readSkills(ctx context.Context, catalog bool) {
	api, ok := s.currentAPI().(skillsAPI)
	if !ok {
		return
	}
	s.skillsRead.Lock()
	defer s.skillsRead.Unlock()
	s.mu.Lock()
	s.skills.Loading = true
	s.mu.Unlock()
	s.changed()
	var list heyaapi.SkillsResponse
	var err error
	if catalog {
		list, err = api.RefreshSkills(ctx)
	} else {
		list, err = api.Skills(ctx)
	}
	s.mu.Lock()
	if ctx.Err() == nil {
		if err == nil {
			s.skills.List = &list
		}
		s.skills.ReadError = skillError(err)
	}
	s.skills.Loading = false
	s.mu.Unlock()
	s.changed()
}
func (s *State) beginSkill() (skillsAPI, bool) {
	api, ok := s.currentAPI().(skillsAPI)
	if !ok {
		return nil, false
	}
	s.mu.Lock()
	if s.skills.Busy || s.skills.List == nil || !s.skills.List.Managed {
		s.mu.Unlock()
		return nil, false
	}
	s.skills.Busy, s.skills.Error = true, ""
	s.mu.Unlock()
	s.changed()
	return api, true
}
func (s *State) finishSkill(err error) {
	s.mu.Lock()
	s.skills.Busy, s.skills.Error = false, skillError(err)
	s.mu.Unlock()
	s.changed()
}

// PlanSkill holds the write gate through an automatic text-only install. A plan
// requiring consent stays immutable until the user confirms that exact plan ID.
func (s *State) PlanSkill(ctx context.Context, request heyaapi.SkillPlanRequest) {
	api, ok := s.beginSkill()
	if !ok {
		return
	}
	s.CancelSkillPlan()
	plan, err := api.PlanSkill(ctx, request)
	if err == nil && ctx.Err() == nil {
		if len(plan.Confirm) == 0 {
			_, err = api.ApplySkill(ctx, plan.ID, nil)
			if err == nil {
				s.RefreshSkills(ctx)
			}
		} else {
			s.mu.Lock()
			s.skills.Plan = &plan
			s.mu.Unlock()
		}
	}
	s.finishSkill(err)
}
func (s *State) CancelSkillPlan() {
	s.mu.Lock()
	s.skills.Plan = nil
	s.mu.Unlock()
	s.changed()
}
func (s *State) ApplySkill(ctx context.Context, id string) {
	api, ok := s.beginSkill()
	if !ok {
		return
	}
	s.mu.Lock()
	plan := s.skills.Plan
	s.skills.Plan = nil
	s.mu.Unlock()
	if plan == nil || plan.ID != id {
		s.finishSkill(&heyaapi.Error{Status: 404, Code: "plan-gone"})
		return
	}
	_, err := api.ApplySkill(ctx, id, append([]string{}, plan.Confirm...))
	if err == nil {
		s.RefreshSkills(ctx)
	}
	s.finishSkill(err)
}
func (s *State) SetSkillEnabled(ctx context.Context, name string, enabled bool) {
	s.changeSkill(ctx, func(api skillsAPI) error { return api.SetSkillEnabled(ctx, name, enabled) })
}
func (s *State) RemoveSkill(ctx context.Context, name string) {
	s.changeSkill(ctx, func(api skillsAPI) error { return api.RemoveSkill(ctx, name) })
}

// GiveSkillToHeya links a skill another program keeps, or takes that link back.
// The list is read again: the skill moves between the two parts of the page.
func (s *State) GiveSkillToHeya(ctx context.Context, name string, give bool) {
	s.changeSkill(ctx, func(api skillsAPI) error {
		if give {
			return api.BorrowSkill(ctx, name)
		}
		return api.UnborrowSkill(ctx, name)
	})
}
func (s *State) changeSkill(ctx context.Context, change func(skillsAPI) error) {
	api, ok := s.beginSkill()
	if !ok {
		return
	}
	err := change(api)
	if err == nil {
		s.RefreshSkills(ctx)
	}
	s.finishSkill(err)
}
