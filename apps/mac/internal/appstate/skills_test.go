package appstate

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"pal/apps/mac/internal/palapi"
)

type skillStateAPI struct {
	*fakeAPI
	muSkills                  sync.Mutex
	reads, refreshes, applies int
	list                      palapi.SkillsResponse
	plan                      palapi.SkillPlan
	confirmed                 []string
	err                       error
}

func (f *skillStateAPI) Skills(context.Context) (palapi.SkillsResponse, error) {
	f.muSkills.Lock()
	defer f.muSkills.Unlock()
	f.reads++
	return f.list, nil
}
func (f *skillStateAPI) RefreshSkills(ctx context.Context) (palapi.SkillsResponse, error) {
	f.muSkills.Lock()
	f.refreshes++
	f.muSkills.Unlock()
	return f.Skills(ctx)
}
func (f *skillStateAPI) PlanSkill(context.Context, palapi.SkillPlanRequest) (palapi.SkillPlan, error) {
	return f.plan, f.err
}
func (f *skillStateAPI) ApplySkill(_ context.Context, _ string, confirmed []string) (string, error) {
	f.applies++
	f.confirmed = confirmed
	return "sample", f.err
}
func (f *skillStateAPI) SetSkillEnabled(context.Context, string, bool) error { return f.err }
func (f *skillStateAPI) RemoveSkill(context.Context, string) error           { return f.err }
func (f *skillStateAPI) BorrowSkill(context.Context, string) error           { return f.err }
func (f *skillStateAPI) UnborrowSkill(context.Context, string) error         { return f.err }
func TestSkillSettingsFrameRefreshes(t *testing.T) {
	api := &skillStateAPI{fakeAPI: &fakeAPI{}, list: palapi.SkillsResponse{Managed: true}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.HandleFrame(ctx, "settings", []byte(`{"rev":9}`))
	eventually(t, "skill refresh", func() bool { api.muSkills.Lock(); defer api.muSkills.Unlock(); return api.reads == 1 })
	s.HandleFrame(ctx, "settings", []byte(`{"rev":9}`))
	s.HandleFrame(ctx, "settings", []byte(`invalid`))
	time.Sleep(20 * time.Millisecond)
	api.muSkills.Lock()
	reads := api.reads
	api.muSkills.Unlock()
	if reads != 1 {
		t.Fatal("duplicate or invalid settings frame read skills")
	}
	s.HandleFrame(ctx, "settings", []byte(`{"rev":10}`))
	eventually(t, "second skill refresh", func() bool { api.muSkills.Lock(); defer api.muSkills.Unlock(); return api.reads == 2 })
}
func TestSkillPlanConsentAndUnmanaged(t *testing.T) {
	api := &skillStateAPI{fakeAPI: &fakeAPI{}, list: palapi.SkillsResponse{Managed: true}, plan: palapi.SkillPlan{ID: "sample", Confirm: []string{"scripts", "replace-own"}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshSkills(ctx)
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	if s.Snapshot().Skills.Plan == nil || api.applies != 0 {
		t.Fatal("installed before confirmation")
	}
	s.CancelSkillPlan()
	s.ApplySkill(ctx, "sample")
	if api.applies != 0 || s.Snapshot().Skills.Error != "plan-gone" {
		t.Fatal("cancelled plan applied")
	}
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	s.ApplySkill(ctx, "other")
	if api.applies != 0 {
		t.Fatal("applied another plan")
	}
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	s.ApplySkill(ctx, "sample")
	if api.applies != 1 || len(api.confirmed) != 2 || api.confirmed[1] != "replace-own" {
		t.Fatal("lost confirmation")
	}
	api.plan.Confirm = nil
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	if api.applies != 2 || len(api.confirmed) != 0 {
		t.Fatal("text plan not automatic")
	}
	api.err = &palapi.Error{Status: 409, Code: "busy"}
	s.RemoveSkill(ctx, "sample")
	if s.Snapshot().Skills.Error != "busy" || s.Snapshot().Skills.Busy {
		t.Fatal("lost failure")
	}
	api.list.Managed = false
	s.RefreshSkills(ctx)
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	s.ApplySkill(ctx, "sample")
	s.SetSkillEnabled(ctx, "sample", true)
	s.RemoveSkill(ctx, "sample")
	// Nothing was sent, so nothing new failed: the last change's error is still the one shown.
	if api.applies != 2 || s.Snapshot().Skills.Error != "busy" {
		t.Fatal("unmanaged mutation")
	}
	s.RefreshSkillCatalog(ctx)
	if api.refreshes != 1 {
		t.Fatal("unmanaged cannot refresh")
	}
}
func TestSkillErrorsKeepOnlyKnownCodes(t *testing.T) {
	if skillError(errors.New("fake-secret")) != "network" || skillError(&palapi.Error{Code: "fake-secret"}) != "failed" {
		t.Fatal("raw error escaped")
	}
}

// An in-flight write is the only one allowed to reach the installer, even if
// two UI actions arrive before the next frame disables the controls.
type skillHeldAPI struct {
	*skillStateAPI
	entered chan struct{}
	release chan struct{}
}

func (f *skillHeldAPI) PlanSkill(ctx context.Context, request palapi.SkillPlanRequest) (palapi.SkillPlan, error) {
	close(f.entered)
	select {
	case <-f.release:
		return f.plan, nil
	case <-ctx.Done():
		return palapi.SkillPlan{}, ctx.Err()
	}
}
func TestSkillWritesAreSerialized(t *testing.T) {
	api := &skillHeldAPI{skillStateAPI: &skillStateAPI{fakeAPI: &fakeAPI{}, list: palapi.SkillsResponse{Managed: true}, plan: palapi.SkillPlan{ID: "preview"}}, entered: make(chan struct{}), release: make(chan struct{})}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshSkills(ctx)
	done := make(chan struct{})
	go func() { defer close(done); s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"}) }()
	<-api.entered
	if !s.Snapshot().Skills.Busy {
		t.Fatal("no write gate")
	}
	s.PlanSkill(ctx, palapi.SkillPlanRequest{Update: "sample"})
	close(api.release)
	<-done
	if api.applies != 1 || s.Snapshot().Skills.Busy {
		t.Fatal("duplicate install or stuck gate")
	}
}
