package main

import (
	"context"
	"encoding/json"
	"fmt"
	"heya/apps/desktop/internal/heyaapi"
	"slices"
	"strings"
	"sync"
)

type fakeTeam struct {
	mu     sync.Mutex
	policy heyaapi.Team
	ais    *heyaapi.AIs
	oldHeya bool // answers /app/ais without accounts, as heya before #1102
	calls  []string
	bodies []map[string]any
	err    error
}

var teamsOf sync.Map

func (f *testAPI) teamData() *fakeTeam {
	v, _ := teamsOf.LoadOrStore(f, &fakeTeam{policy: heyaapi.Team{DispatchOn: true, UpdatedAt: 1, Guards: map[string]bool{}, Fallback: map[string][]string{}}})
	return v.(*fakeTeam)
}
func (f *testAPI) Team(context.Context) (heyaapi.Team, error) {
	d := f.teamData()
	d.mu.Lock()
	defer d.mu.Unlock()
	var out heyaapi.Team
	b, _ := json.Marshal(d.policy)
	_ = json.Unmarshal(b, &out)
	return out, nil
}
func (f *testAPI) AIs(context.Context) (heyaapi.AIs, error) {
	d := f.teamData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ais != nil {
		var out heyaapi.AIs
		b, _ := json.Marshal(d.ais)
		_ = json.Unmarshal(b, &out)
		if out.Accounts == nil && !d.oldHeya {
			out.Accounts = f.heyaAccounts(out.Sources)
		}
		return out, nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	out := heyaapi.AIs{}
	byName := map[string]heyaapi.SeatStatus{}
	for _, s := range f.seatStatus.Seats {
		byName[s.Name] = s
	}
	a := f.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	assigned := map[string]bool{}
	for _, account := range a.list.Accounts {
		source := heyaapi.AISource{ID: "account:" + account.Name, Label: account.Label, Kind: "account", Vendor: account.Kind}
		for _, seat := range account.Seats {
			cost := "subscription"
			source.Models = append(source.Models, heyaapi.AIModel{Seat: seat.Name, Label: seat.Label, State: "idle", Cost: &cost})
			assigned[seat.Name] = true
		}
		out.Sources = append(out.Sources, source)
	}
	for _, seat := range f.seats.Seats {
		if assigned[seat.Name] {
			continue
		}
		cost := "subscription"
		kind := "account"
		if seat.Cost == "free" {
			cost = "free"
			kind = "tool"
		}
		state := byName[seat.Name]
		id := "tool:" + seat.Name
		out.Sources = append(out.Sources, heyaapi.AISource{ID: id, Label: seat.Label, Kind: kind, Vendor: seat.Adapter, Models: []heyaapi.AIModel{{Seat: seat.Name, Label: seat.Label, Cost: &cost, State: state.State, Paused: state.Disabled}}})
	}
	return out, nil
}
func (f *testAPI) ChangeTeam(_ context.Context, method, path string, body map[string]any) error {
	d := f.teamData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.calls = append(d.calls, method+" "+path)
	d.bodies = append(d.bodies, body)
	if d.err != nil {
		return d.err
	}
	if strings.HasPrefix(path, "/app/team/rules") {
		revision := 0
		switch value := body["expectedRevision"].(type) {
		case int:
			revision = value
		case *int:
			if value != nil {
				revision = *value
			}
		}
		var existing *heyaapi.TeamRule
		for i := range d.policy.Rules {
			rule := &d.policy.Rules[i]
			if path == fmt.Sprintf("/app/team/rules/%d", rule.ID) || (body["kind"] == rule.Kind && body["lane"] == rule.Lane) {
				existing = rule
				break
			}
		}
		if (existing != nil && revision != existing.Revision) || (existing == nil && revision != 0) {
			return &heyaapi.Error{Status: 409}
		}
	}
	if path == "/app/team/guard" {
		d.policy.Guards[body["guard"].(string)] = body["enabled"].(bool)
		d.policy.UpdatedAt++
		return nil
	}
	if strings.HasPrefix(path, "/app/team/rules") {
		if strings.Contains(path, "from-task") || path == "/app/team/rules" {
			kind, lane := body["kind"].(string), body["lane"].(string)
			for i := range d.policy.Rules {
				if d.policy.Rules[i].Kind == kind && d.policy.Rules[i].Lane == lane {
					d.policy.Rules[i].Seats = slices.Clone(body["seats"].([]string))
					d.policy.Rules[i].Revision++
					return nil
				}
			}
			d.policy.Rules = append(d.policy.Rules, heyaapi.TeamRule{ID: int64(len(d.policy.Rules) + 1), Revision: 1, Kind: kind, Lane: lane, Seats: slices.Clone(body["seats"].([]string))})
			return nil
		}
		var id int64
		fmt.Sscanf(path, "/app/team/rules/%d", &id)
		for i, rule := range d.policy.Rules {
			if rule.ID != id {
				continue
			}
			if method == "DELETE" {
				d.policy.Rules = append(slices.Clone(d.policy.Rules[:i]), d.policy.Rules[i+1:]...)
				return nil
			}
			if before, ok := body["before"]; ok {
				rest := append(slices.Clone(d.policy.Rules[:i]), d.policy.Rules[i+1:]...)
				rule.Revision++
				index := len(rest)
				for j, r := range rest {
					if r.ID == before {
						index = j
						break
					}
				}
				d.policy.Rules = append(rest[:index], append([]heyaapi.TeamRule{rule}, rest[index:]...)...)
				return nil
			}
			d.policy.Rules[i].Seats = slices.Clone(body["seats"].([]string))
			d.policy.Rules[i].Kind = body["kind"].(string)
			d.policy.Rules[i].Revision++
			return nil
		}
	}
	return nil
}
func (f *testAPI) DraftTeamRule(context.Context, string) (heyaapi.RuleDraft, error) {
	return heyaapi.RuleDraft{Kind: "调研", Lane: "draft", Seats: []string{"qoder"}}, nil
}
