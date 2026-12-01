package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

func (a *App) refreshAgents() {
	ctx := a.context()
	a.run(func() { a.state.RefreshAgents(ctx) })
}
func agentLanes() []struct{ key, label, note string } {
	return []struct{ key, label, note string }{
		{"main", locales.AgentsMain(), locales.AgentsMainNote()},
		{"change", locales.AgentsChange(), locales.AgentsChangeNote()},
		{"check", locales.AgentsCheck(), locales.AgentsCheckNote()},
		{"research", locales.AgentsResearch(), locales.AgentsResearchNote()},
	}
}

// The AI page's segments: 供应商 is the default, so it is "".
const (
	agentSegProviders = ""
	agentSegAgents    = "agents"
	agentSegDivision  = "division"
	agentSegUsage     = "usage"
	agentSegRules     = "rules"
)

func (a *App) agentsTab(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	view, accounts := a.state.AgentsView(), a.state.AccountsView()
	if view.Conflict {
		ui.Text(c, locales.AgentsConflict()).FontSize(kit.FontBody).TextColor(p.Accent)
	}
	for _, err := range []string{view.Error, snapshot.Team.Error, accounts.Error, snapshot.SeatError} {
		if err != "" {
			kit.ErrorRow(c, err)
		}
	}
	simple := a.reports != "" && singleSubscription(snapshot.Team)
	pageShown, pool := view.Page != nil && !view.Old, !snapshot.XhzPool.Missing
	switch {
	case view.Old:
		kit.ErrorRow(c, locales.AgentsOldBackend())
	case view.Page == nil:
		kit.TeamText(c, locales.AisLoading())
	}
	// The segments' bar is in the AI page's heading (aiTab); this is
	// the Agent, 分工 and 规则 segments' content, the tools for any other.
	chosen := agentSegmentOf(a.agentsSegments(snapshot), a.agentsSeg)
	if a.agentsSeg == agentSegDivision || a.agentsSeg == agentSegRules {
		chosen = agentSegDivision
	}
	// What the Agent answer carries is drawn only once it arrived. The account
	// list, the division lanes, the rules, the pool and the hand-over switch
	// come from other answers, so a failed or old Agent read does not take them
	// away.
	switch chosen {
	case agentSegDivision:
		a.division.View(c, view, snapshot, simple)
	default:
		a.agentsListSegment(c, view, snapshot, accounts, pageShown, pool)
	}
	ui.Row(c).Gap(8).Children(func() {
		if view.Error != "" || view.Old {
			if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
				a.refreshAgents()
			}
		}
	})
}

// agentsSegments are the account management page's internal sections.
func (a *App) agentsSegments(snapshot appstate.Snapshot) []struct{ key, label string } {
	return []struct{ key, label string }{
		{agentSegProviders, locales.AiSegProviders()},
		{agentSegAgents, locales.SettingsNavAgents()},
		{agentSegUsage, locales.AiSegUsage()},
	}
}

// agentsRulesShown says whether the rules under 分工 have anything to say:
// heya can draft a rule, there is one, or a pick went another way.
func agentsRulesShown(team appstate.TeamView) bool {
	policy := team.Policy
	if policy == nil {
		return false
	}
	if policy.DraftOn == nil || *policy.DraftOn || len(policy.Rules) > 0 {
		return true
	}
	return len(unusualPicks(policy.Recent)) > 0
}

// agentSegmentOf is the segment to draw: the one chosen last while it is
// still there, else the providers. The rules segment chosen before
//  is 分工 now, where the rules went.
func agentSegmentOf(segments []struct{ key, label string }, wanted string) string {
	if wanted == agentSegRules {
		wanted = agentSegDivision
	}
	for _, segment := range segments {
		if segment.key == wanted {
			return wanted
		}
	}
	return agentSegProviders
}

// agentsSegmentBar is the row of segments, the one shown raised, as Settings'
// Mode and Language rows are.
func (a *App) agentsSegmentBar(c *ui.Context, segments []struct{ key, label string }, chosen *string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Children(func() {
		ui.Row(c).Gap(4).Padding(3).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
			for _, segment := range segments {
				on := *chosen == segment.key
				item := ui.ButtonBase(c).Label(locales.AgentsSegSwitchLabel(segment.label)).Padding(5, 14).Radius(kit.RadiusControl)
				color := p.Ink2
				switch {
				case on:
					item.Background(p.Card).Border(1, p.Line)
					color = p.InkStrong
				case item.Hovered():
					color = p.Ink
				}
				item.Children(func() { ui.Text(c, segment.label).FontSize(kit.FontBody).TextColor(color) })
				if item.Clicked() && !on {
					*chosen = segment.key
				}
			}
		})
	})
}

// agentsNotices are the add flows' running state and the hand-over
// component's download, above the list and a tool's details alike.
// The download card shows whenever heya says it is needed, not only while the
// add panel is open.
func (a *App) agentsNotices(c *ui.Context, accounts appstate.AccountsView) {
	if accounts.List == nil {
		return
	}
	if accounts.List.Restarting {
		kit.TeamText(c, locales.AisSaved())
	}
	if login := accounts.List.Login; login != nil {
		if login.State == "running" {
			kit.TeamText(c, locales.AisSigningIn())
		} else if login.State == "failed" {
			kit.ErrorRow(c, locales.AisSignInFailed())
		}
	}
	if d := accounts.List.Dispatch; d != nil && d.Needed && !a.dispatchUnsupported() {
		a.dispatchCard(c, d, accounts.Working != "")
	}
}

// agentAddPanel is 添加账号: what this Mac has and the three ways to add an
// account (: it used to sit at the foot of the page).
func (a *App) agentAddPanel(c *ui.Context, accounts appstate.AccountsView, busy bool) {
	a.accountAdd(c, accounts, busy, accounts.List.Login != nil && accounts.List.Login.State == "running")
}

func agentByID(page *heyaapi.AgentsPage, id string) *heyaapi.AgentRow {
	if page == nil {
		return nil
	}
	for i := range page.Agents {
		if page.Agents[i].ID == id {
			return &page.Agents[i]
		}
	}
	return nil
}

func (a *App) anyAgentHasXhz(snapshot appstate.Snapshot, agents []heyaapi.AgentRow) bool {
	for _, agent := range agents {
		if a.agentHasXhz(snapshot, agent) {
			return true
		}
	}
	return false
}

// agentsRules is the 规则 block under 分工: the owner's dispatch rules, one
// row each, and the latest picks that went another way (: they used to
// hide on the old page's 高级). No 用一句话加规则 here (老板 via, 需求屏 8).
func (a *App) agentsRules(c *ui.Context, view appstate.TeamView) {
	policy := view.Policy
	if policy == nil {
		return
	}
	// Without the small model heya can neither write a draft nor tell what kind of work a task is: no entry, and no empty section.
	canDraft := policy.DraftOn == nil || *policy.DraftOn
	seatSection(c, locales.AiCardRules(), "", func() {
		wrote := false
		if canDraft || len(policy.Rules) > 0 {
			if len(policy.Rules) == 0 {
				ui.Row(c).FillWidth().Padding(12, 14).Children(func() { kit.TeamText(c, locales.TeamHabit()) })
			}
			for i, rule := range policy.Rules {
				if i > 0 {
					kit.NavRule(c)
				}
				a.teamRuleRow(c, view, rule)
			}
			wrote = true
		}
		if len(unusualPicks(policy.Recent)) > 0 {
			if wrote {
				kit.NavRule(c)
			}
			ui.Column(c).FillWidth().Padding(12, 14).Children(func() { a.recentSection(c, view) })
		}
	})
}

// aiCardPart is a part of a card: its name, a note and what it holds, with
// no box of its own (the card is the box).
func aiCardPart(c *ui.Context, title, note string, body func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(6).Children(func() {
		ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		if note != "" {
			ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		}
		ui.Column(c).FillWidth().Gap(4).Children(body)
	})
}

func (a *App) agentAssignmentRow(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, lane, title, note string) {
	p, page := kit.Colors(c.Theme().Dark), view.Page
	current := page.Team.Main
	if lane != "main" {
		current = heyaapi.AgentPick{}
		if pick := page.Team.Hand[lane].Primary.Pick; pick != nil {
			current = *pick
		}
	}
	who := locales.AgentsSelf()
	if current.Agent != "" {
		who = agentPickLabel(*page, current)
	}
	open := a.agentMenu("primary:" + lane)
	outer := ui.Column(c).Padding(10, 14).Gap(4).FillWidth()
	effective := current
	if effective.Agent == "" {
		effective = page.Team.Main
	}
	sameMaker := lane == "check" && snapshot.Team.Policy != nil && snapshot.Team.Policy.Guards["cross-vendor-review"] && (current.Agent == "" || divisionSameMaker(*page, snapshot, effective))
	connected := a.agentConnectedLane == lane && !a.agentConnectedAt.IsZero() && a.now().Sub(a.agentConnectedAt) < 5*time.Second
	if connected {
		outer.Background(p.AccentSoft)
		c.After(5*time.Second - a.now().Sub(a.agentConnectedAt))
	}
	// Lane name on the left; on the right the choice as a framed dropdown, what the lane is for under it,
	// then its backups.
	outer.Children(func() {
		ui.Row(c).Gap(12).AlignItems(ui.Start).FillWidth().Children(func() {
			ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink2).Width(92).Padding(8, 0, 0, 0)
			ui.Column(c).Grow(1).Gap(6).Children(func() {
				a.agentAssignmentBody(c, view, snapshot, lane, title, note, current, who, open, sameMaker, connected)
			})
		})
	})
}

// agentAssignmentBody is a lane's right column: the dropdown, its note and menu, the hints and the backups.
func (a *App) agentAssignmentBody(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, lane, title, note string, current heyaapi.AgentPick, who string, open *bool, sameMaker, connected bool) {
	p, page := kit.Colors(c.Theme().Dark), view.Page
	{
		row := kit.InsetRing(ui.ButtonBase(c).Label(locales.AgentsChoose(title)).Disabled(view.Busy).FillWidth().
			Padding(7, 12).Radius(kit.RadiusControl).Border(1, p.ButtonLine), kit.RadiusControl)
		if *open || row.Hovered() {
			row.Background(p.Card2)
		}
		row.Children(func() {
			ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Text(c, who).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine().Grow(1).Shrink(1)
				usagePick := current
				if usagePick.Agent == "" {
					usagePick = page.Team.Main
				}
				if usage := a.divisionUsage(*page, usagePick); usage != "" {
					ui.Text(c, usage).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine().Shrink(0)
				}
				ui.Icon(c, iconChevronDown).FontSize(14).TextColor(p.Ink2)
			})
		})
		ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		if row.Clicked() {
			toggleAgentMenu(c, row, row, open)
		}
		a.agentMenuPanel(c, row, open, 320, func() {
			if lane != "main" {
				if agentChoiceItem(c, locales.AgentsSelf(), locales.AgentsSelfNote(), current.Agent == "") && !view.Busy {
					*open = false
					a.saveAgentLane(*page, lane, heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}, Backups: []heyaapi.AgentPick{}})
				}
				menuRule(c)
			}
			a.agentPickSteps(c, *page, snapshot, "primary:"+lane, current, open, nil, view.Busy, func(pick heyaapi.AgentPick) {
				if lane == "main" {
					change := heyaapi.AgentsChange{Rev: page.Rev, Main: &pick}
					// A backup made main leaves the backups; the rest keep their order.
					if slices.Contains(page.Team.MainBackups, pick) {
						backups := slices.DeleteFunc(slices.Clone(page.Team.MainBackups), func(p heyaapi.AgentPick) bool { return p == pick })
						change.MainBackups = &backups
					}
					a.saveAgents(change)
					return
				}
				plan := page.Team.Hand[lane]
				plan.Primary = heyaapi.AgentAssignment{Kind: "pick", Pick: &pick}
				// Promoting a backup removes its duplicate; the remaining order is unchanged.
				plan.Backups = slices.DeleteFunc(slices.Clone(plan.Backups), func(p heyaapi.AgentPick) bool { return p == pick })
				a.saveAgentLane(*page, lane, plan)
			})
		})
		a.closeAgentBrowse("primary:"+lane, *open)
		if sameMaker {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				hint := checkSameMakerNote(*page)
				if current.Agent == "" {
					hint = locales.AiReviewSelfSameMaker()
				}
				ui.Text(c, hint).FontSize(kit.FontCaption).TextColor(p.Amber).LineHeight(1.4).Pretty()
				if kit.CompactOutlineButton(c, locales.AiReviewDifferent()).TextColor(p.Amber).Clicked() {
					*open = true
				}
			})
		}
		if connected {
			kit.TeamText(c, locales.AiConnectDone(a.agentConnectedName, title))
		}
		ui.Column(c).Gap(6).FillWidth().Children(func() { a.agentBackups(c, view, snapshot, lane, title) })
	}
}
func (a *App) agentMenu(key string) *bool {
	if a.modelMenus == nil {
		a.modelMenus = map[string]*bool{}
	}
	key = "agents:" + key
	if a.modelMenus[key] == nil {
		a.modelMenus[key] = new(bool)
	}
	return a.modelMenus[key]
}
func (a *App) saveAgents(change heyaapi.AgentsChange) {
	ctx := a.context()
	a.run(func() { a.state.ChangeAgents(ctx, change) })
}
func (a *App) saveAgentLane(page heyaapi.AgentsPage, lane string, plan heyaapi.AgentLane) {
	if plan.Backups == nil {
		plan.Backups = []heyaapi.AgentPick{}
	}
	a.saveAgents(heyaapi.AgentsChange{Rev: page.Rev, Lanes: map[string]heyaapi.AgentLane{lane: plan}})
}

// agentLanePlan is a lane's plan; main's is its first choice and its backups ( ④c1).
func agentLanePlan(page heyaapi.AgentsPage, lane string) heyaapi.AgentLane {
	if lane == "main" {
		main := page.Team.Main
		return heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &main}, Backups: page.Team.MainBackups}
	}
	return page.Team.Hand[lane]
}

func agentPickLabel(page heyaapi.AgentsPage, pick heyaapi.AgentPick) string {
	if label := page.Labels[pick.Key()]; label != "" {
		return accountName(label) // heya's words name the account as it was added
	}
	base := pick
	base.Effort = ""
	label := accountName(page.Labels[base.Key()])
	if label == "" {
		label = agentPickNames(page, pick)
	}
	if pick.Effort != "" {
		label += " · " + effortLabel(pick.Effort)
	}
	return label
}

// agentPickNames is a pick said by the names the page has for its tool,
// account and model, when heya sent no label for it ( 细节普查: the
// dropdown showed 「claude-code · sub · opus」); an ID only where nothing
// names it, a model ID as people say it.
func agentPickNames(page heyaapi.AgentsPage, pick heyaapi.AgentPick) string {
	agent, account, model := pick.Agent, pick.Account, modelName(&pick.Model, pick.Model)
	for _, row := range page.Agents {
		if row.ID != pick.Agent {
			continue
		}
		if row.Label != "" {
			agent = row.Label
		}
		for _, acc := range row.Accounts {
			if acc.ID != pick.Account {
				continue
			}
			if acc.Label != "" {
				account = accountName(acc.Label)
			}
			for _, m := range acc.Models {
				if m.ID == pick.Model && m.Label != "" && m.Label != m.ID { // an ID as its label is said as people say it
					model = m.Label
				}
			}
		}
	}
	return strings.Join([]string{agent, account, model}, " · ")
}

func agentModelPicks(agent heyaapi.AgentRow, account heyaapi.AgentAccount, model heyaapi.AgentModel) []heyaapi.AgentPick {
	efforts := model.Efforts
	if len(efforts) == 0 {
		efforts = []string{model.DefaultEffort}
	}
	if model.AllowDefaultEffort && !slices.Contains(efforts, "") {
		efforts = append([]string{""}, efforts...)
	}
	picks := make([]heyaapi.AgentPick, 0, len(efforts))
	for _, effort := range efforts {
		picks = append(picks, heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID, Effort: effort})
	}
	return picks
}
func agentPickOn(agent heyaapi.AgentRow, account heyaapi.AgentAccount, model heyaapi.AgentModel, pick heyaapi.AgentPick) bool {
	base := pick
	base.Effort = ""
	return agent.On && account.On && model.On && !slices.Contains(model.PausedPicks, pick.Key()) && !slices.Contains(model.PausedPicks, base.Key())
}

// checkSameMakerNote says whom a 做完把关 entry is the same maker as (as the backend compares it): 改东西's
// first choice by name, or main when main does 改东西 itself.
func checkSameMakerNote(page heyaapi.AgentsPage) string {
	if change, ok := page.Team.Hand["change"]; ok && change.Primary.Kind == "pick" && change.Primary.Pick != nil {
		return locales.AgentsCheckSameMakerAs(agentPickLabel(page, *change.Primary.Pick))
	}
	return locales.AgentsCheckSameMaker()
}

// checkSameMaker: a 做完把关 entry the backend lists as 改东西's maker, while 「换一家公司检查」 is on. The App
// does not guess makers from names.
func checkSameMaker(page heyaapi.AgentsPage, snapshot appstate.Snapshot, pick heyaapi.AgentPick) bool {
	policy := snapshot.Team.Policy
	return policy != nil && policy.Guards["cross-vendor-review"] && slices.Contains(page.CheckSameMaker, pick.Key())
}

// agentPickPaused: the pick's tool, account, model or tier is paused. One the catalog no longer has is not.
func agentPickPaused(page heyaapi.AgentsPage, pick heyaapi.AgentPick) bool {
	for _, agent := range page.Agents {
		for _, account := range agent.Accounts {
			for _, model := range account.Models {
				if agent.ID == pick.Agent && account.ID == pick.Account && model.ID == pick.Model {
					return !agentPickOn(agent, account, model, pick)
				}
			}
		}
	}
	return false
}
func agentChoices(page heyaapi.AgentsPage) []heyaapi.AgentPick {
	var picks []heyaapi.AgentPick
	for _, agent := range page.Agents {
		for _, account := range agent.Accounts {
			for _, model := range account.Models {
				for _, pick := range agentModelPicks(agent, account, model) {
					if agentPickOn(agent, account, model, pick) {
						picks = append(picks, pick)
					}
				}
			}
		}
	}
	return picks
}
func (a *App) savePause(view appstate.AgentsView, target string, paused bool) {
	if view.Page == nil {
		return
	}
	a.saveAgents(heyaapi.AgentsChange{Rev: view.Page.Rev, Pauses: []heyaapi.AgentPause{{Target: target, Paused: paused}}})
}
func (a *App) savePauses(view appstate.AgentsView, pauses []heyaapi.AgentPause) {
	if view.Page == nil || len(pauses) == 0 {
		return
	}
	a.saveAgents(heyaapi.AgentsChange{Rev: view.Page.Rev, Pauses: pauses})
}

// agentEfforts orders the five editable default tiers. Existing other
// tiers remain visible as the current value and retain their pause semantics.
func agentEfforts(model heyaapi.AgentModel) []string {
	if len(model.Efforts) > 0 {
		order := []string{"low", "medium", "high", "xhigh", "max"}
		out := slices.DeleteFunc(slices.Clone(model.Efforts), func(e string) bool { return !slices.Contains(order, e) })
		slices.SortStableFunc(out, func(a, b string) int {
			ai, bi := slices.Index(order, a), slices.Index(order, b)
			if ai < 0 {
				ai = len(order)
			}
			if bi < 0 {
				bi = len(order)
			}
			return ai - bi
		})
		return slices.Compact(out)
	}
	if slices.Contains([]string{"low", "medium", "high", "xhigh", "max"}, model.DefaultEffort) {
		return []string{model.DefaultEffort}
	}
	return nil
}
func agentTierPaused(model heyaapi.AgentModel, base heyaapi.AgentPick, effort string) bool {
	if slices.Contains(model.PausedPicks, base.Key()) {
		return true
	}
	pick := base
	pick.Effort = effort
	return slices.Contains(model.PausedPicks, pick.Key())
}

// agentModelPauses is the model switch's write. Off pauses the whole model; on clears that pause
// and every tier pause under this model, so the page reads back the same as the backend.
func agentModelPauses(model heyaapi.AgentModel, base heyaapi.AgentPick, on bool) []heyaapi.AgentPause {
	if !on {
		return []heyaapi.AgentPause{{Target: "model:" + base.Key(), Paused: true}}
	}
	pauses := []heyaapi.AgentPause{{Target: "model:" + base.Key(), Paused: false}}
	for _, pick := range model.PausedPicks {
		if pick != base.Key() && strings.HasPrefix(pick, base.Key()+"@") {
			pauses = append(pauses, heyaapi.AgentPause{Target: "model:" + pick, Paused: false})
		}
	}
	return pauses
}

// oldAccountFor finds the account row GET /api/accounts lists for an Agent
// account, by the credential the Agent answer names. The catalog's account id
// is not a link: two tools may each list a 「default」 account, and an account
// id may differ from its credential's name, so matching by id would put one
// tool's rename, sign-in and delete on the other's. Neither side may be empty;
// an old backend that sends no credential gets no actions rather than a guess
//.
func oldAccountFor(list *heyaapi.AccountsResponse, credential string) *heyaapi.Account {
	if list == nil || credential == "" {
		return nil
	}
	for i := range list.Accounts {
		if list.Accounts[i].Name == credential {
			return &list.Accounts[i]
		}
	}
	return nil
}

func aiSourceByID(ais *heyaapi.AIs, id string) *heyaapi.AISource {
	if ais == nil {
		return nil
	}
	for i := range ais.Sources {
		if ais.Sources[i].ID == id {
			return &ais.Sources[i]
		}
	}
	return nil
}

// agentSourceFor is the source that belongs to an Agent account. With the
// catalog active, /app/ais lists one source per account under the same
// 「agent/account」 id (src/agents/roster.ts, activeRoster). Nothing else is a
// definite link: a label may be shared by two sources, and neither a tool id
// nor a model running somewhere proves which account the source is. An account
// without its own source shows no quota or credits rather than another
// account's.
func agentSourceFor(ais *heyaapi.AIs, agent heyaapi.AgentRow, account heyaapi.AgentAccount) *heyaapi.AISource {
	if ais == nil {
		return nil
	}
	return aiSourceByID(ais, agent.ID+"/"+account.ID)
}

// agentSeatFor is the seat a catalog model is run by, so the model row keeps
// its default tier and the chat/new-task actions. The source is the
// account's own, so a seat listed there belongs to that account; the label is
// not a link.
func agentSeatFor(snapshot appstate.Snapshot, source *heyaapi.AISource, model heyaapi.AgentModel, catalogs ...[]heyaapi.AgentModel) *heyaapi.Seat {
	if source == nil {
		return nil
	}
	for _, listed := range source.Models {
		for i := range snapshot.Seats {
			seat := &snapshot.Seats[i]
			if seat.Name != listed.Seat {
				continue
			}
			id := deref(seat.Model)
			if len(catalogs) > 0 {
				id = agentRowModelID(catalogs[0], id)
			}
			if id == model.ID || seat.Model == nil && model.ID == listed.Seat {
				return seat
			}
		}
	}
	return nil
}

// agentModelReadOnly says whether the account's own source runs this model
// read-only. The catalog answer carries no capability, so this is known only
// when the source is paired; an unknown one stays listed and the backend
// answers a refused save.
func agentModelReadOnly(snapshot appstate.Snapshot, agent heyaapi.AgentRow, account heyaapi.AgentAccount, model heyaapi.AgentModel) bool {
	source := agentSourceFor(snapshot.Team.AIs, agent, account)
	seat := agentSeatFor(snapshot, source, model, account.Models)
	if seat == nil {
		return false
	}
	listed := sourceModelForSeat(source, seat.Name)
	return listed != nil && listed.ReadOnly
}

// agentHasXhz says whether the tool's card is where the 小浣熊 pool belongs
//: under the source that has the xhz seat.
func (a *App) agentHasXhz(snapshot appstate.Snapshot, agent heyaapi.AgentRow) bool {
	for _, account := range agent.Accounts {
		source := agentSourceFor(snapshot.Team.AIs, agent, account)
		if source == nil {
			continue
		}
		for _, model := range source.Models {
			if model.Seat == "xhz" {
				return true
			}
		}
	}
	return false
}

// Choice labels distinguish menu items from the same Pick shown in another row.
func agentChoiceItem(c *ui.Context, label, note string, chosen bool) bool {
	p := kit.Colors(c.Theme().Dark)
	row := kit.InsetRing(ui.ButtonBase(c).Label(locales.AgentsPick(label)).FillWidth().Padding(6, 9).Radius(5), 4)
	if chosen {
		row.Background(p.AccentSoft)
	} else if row.Hovered() {
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Column(c).Gap(3).FillWidth().Children(func() {
			ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			}
		})
	})
	return row.Clicked()
}
