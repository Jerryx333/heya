package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/pages/division"
	"heya/apps/desktop/internal/heyaapi"
)

type divisionHost struct{ a *App }

func (h divisionHost) DispatchUnsupported() bool { return h.a.dispatchUnsupported() }

func (h divisionHost) Reminder(c *ui.Context, p heyaapi.AgentsPage)   { h.a.divisionReminder(c, p) }
func (h divisionHost) HasConnections(p heyaapi.AgentsPage) bool       { return h.a.divisionHasConnections(p) }
func (h divisionHost) LoadUsage()                                    { h.a.aiUsage.Wanted(false) }
func (divisionHost) Section(c *ui.Context, t, n string, body func()) { seatSection(c, t, n, body) }
func (divisionHost) Lanes() []division.Lane {
	lanes := agentLanes()
	out := make([]division.Lane, len(lanes))
	for i, l := range lanes {
		out[i] = division.Lane{Key: l.key, Label: l.label, Note: l.note}
	}
	return out
}
func (h divisionHost) Assignment(c *ui.Context, v appstate.AgentsView, s appstate.Snapshot, key, label, note string) {
	h.a.agentAssignmentRow(c, v, s, key, label, note)
}
func (h divisionHost) Handover(c *ui.Context, s appstate.Snapshot) { h.a.dispatchRows(c, s) }
func (h divisionHost) RuleSwitches(c *ui.Context, t appstate.TeamView, simple bool) {
	h.a.ruleSwitches(c, t, simple)
}
func (divisionHost) RulesShown(t appstate.TeamView) bool        { return agentsRulesShown(t) }
func (h divisionHost) Rules(c *ui.Context, t appstate.TeamView) { h.a.agentsRules(c, t) }
func (h divisionHost) MainMenu() *bool                          { return h.a.agentMenu("primary:main") }
func (h divisionHost) MainMenuClosed(open bool)                 { h.a.closeAgentBrowse("primary:main", open) }
func (h divisionHost) PickMain(c *ui.Context, view appstate.AgentsView, s appstate.Snapshot, open *bool) {
	h.a.agentPickSteps(c, *view.Page, s, "primary:main", heyaapi.AgentPick{}, open, nil, view.Busy, func(pick heyaapi.AgentPick) {
		h.a.saveAgents(heyaapi.AgentsChange{Rev: view.Page.Rev, Main: &pick})
	})
}
