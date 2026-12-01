package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"heya/apps/desktop/internal/pages/usage"
	"path/filepath"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

type divisionPreferences struct {
	Dismissed                  bool `json:"reviewNudgeDismissed"`
	loaded, awaitingMain, show bool
	failure                    string
}

func (a *App) divisionPreferencePath() string {
	if a.themeFile == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.themeFile), "division.json")
}

func (a *App) divisionReminder(c *ui.Context, page heyaapi.AgentsPage) {
	for _, issue := range page.DivisionSyncIssues {
		text := locales.AisDivisionUnavailable(issue.Computer, strings.Join(issue.Labels, locales.CommonListSeparator()))
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2).Pretty()
	}
	if suggestion := page.CheckSuggestion; suggestion != nil {
		busy := a.state.AgentsView().Busy
		answer := func(accept bool) {
			a.run(func() { a.state.AnswerCheckSuggestion(a.context(), page.Rev, suggestion.Pick, accept) })
		}
		seatSection(c, locales.AiCheckSuggestion(suggestion.Label), suggestion.Reason, func() {
			ui.Row(c).Gap(10).Padding(12, 14).Children(func() {
				if kit.PrimaryButton(c, locales.AiCheckAccept()).Disabled(busy).Clicked() && !busy {
					answer(true)
				}
				if kit.OutlineButton(c, locales.AiCheckDismiss()).Disabled(busy).Clicked() && !busy {
					answer(false)
				}
			})
		})
		return
	}
	f := &a.divisionPrefs
	mainChosen := a.divisionMainChosen(page)
	if !f.loaded {
		if path := a.divisionPreferencePath(); path != "" {
			data, err := os.ReadFile(path)
			if err == nil {
				var saved divisionPreferences
				if json.Unmarshal(data, &saved) == nil {
					f.Dismissed = saved.Dismissed
				}
			}
		}
		f.loaded, f.awaitingMain = true, !mainChosen
	}
	if !mainChosen {
		f.awaitingMain = true
	}
	if f.awaitingMain && mainChosen {
		f.show, f.awaitingMain = !f.Dismissed, false
	}
	if f.failure != "" {
		kit.TeamText(c, f.failure)
	}
	if !f.show || f.Dismissed {
		return
	}
	seatSection(c, locales.AiReviewReminder(), "", func() {
		ui.Row(c).Gap(10).Padding(12, 14).Children(func() {
			if kit.OutlineButton(c, locales.AiReviewLater()).Clicked() {
				a.dismissDivisionReminder()
			}
			if kit.PrimaryButton(c, locales.AiReviewChoose()).Clicked() {
				a.dismissDivisionReminder()
				*a.agentMenu("primary:check") = true
			}
		})
	})
}

func (a *App) dismissDivisionReminder() bool {
	f := &a.divisionPrefs
	path := a.divisionPreferencePath()
	if path == "" {
		f.Dismissed, f.show, f.failure = true, false, ""
		return true
	}
	data, _ := json.Marshal(divisionPreferences{Dismissed: true})
	err := os.MkdirAll(filepath.Dir(path), 0700)
	if err == nil {
		err = os.WriteFile(path+".tmp", data, 0600)
	}
	if err == nil {
		err = os.Rename(path+".tmp", path)
	}
	if err != nil {
		f.failure = locales.AiReviewSaveFailed()
		return false
	}
	f.Dismissed, f.show, f.failure = true, false, ""
	return true
}

// Only explicit catalog makers can supplement the server's same-maker list.
// Unknown names and model IDs are never parsed to invent a company.
func divisionMaker(page heyaapi.AgentsPage, pick heyaapi.AgentPick) string {
	account := agentAccountOf(page, pick.Agent+"/"+pick.Account)
	if account == nil {
		return ""
	}
	for _, model := range account.Models {
		if model.ID == pick.Model {
			return model.Maker
		}
	}
	return ""
}

func divisionSameMaker(page heyaapi.AgentsPage, snapshot appstate.Snapshot, pick heyaapi.AgentPick) bool {
	policy := snapshot.Team.Policy
	if policy == nil || !policy.Guards["cross-vendor-review"] {
		return false
	}
	if checkSameMaker(page, snapshot, pick) {
		return true
	}
	maker := divisionMaker(page, pick)
	if maker == "" {
		return false
	}
	writer := page.Team.Main
	if change := page.Team.Hand["change"].Primary; change.Kind == "pick" && change.Pick != nil {
		writer = *change.Pick
	}
	return maker == divisionMaker(page, writer)
}

// /app/usage identifies Claude by credential, Codex by catalog account ID.
// Neither the account label nor the model name is an identity link.
func (a *App) divisionUsage(page heyaapi.AgentsPage, pick heyaapi.AgentPick) string {
	account := agentAccountOf(page, pick.Agent+"/"+pick.Account)
	if account == nil || account.Cost != "subscription" || account.APIHost != "" {
		return ""
	}
	for _, accountUsage := range a.aiUsage.Accounts() {
		match := pick.Agent == "claude-code" && accountUsage.Kind == "claude" && account.Credential != "" && accountUsage.Account == account.Credential || pick.Agent == "codex" && accountUsage.Kind == "chatgpt" && accountUsage.Account == account.ID
		if !match {
			continue
		}
		var parts []string
		for _, window := range usage.Windows(accountUsage.Kind, accountUsage.Windows) {
			if window.Model != "" || math.IsNaN(window.Used) || math.IsInf(window.Used, 0) || window.ResetsAt != nil && *window.ResetsAt <= a.now().UnixMilli() {
				continue
			}
			used := fmt.Sprintf("%.0f", math.Max(0, math.Min(100, window.Used)))
			switch window.Window {
			case "week":
				parts = append(parts, locales.AgentsWeekUsed(used))
			case "5h":
				parts = append(parts, locales.AgentsFiveHoursUsed(used))
			}
		}
		return strings.Join(parts, " · ")
	}
	return ""
}

func (a *App) divisionMainChosen(page heyaapi.AgentsPage) bool {
	agent := agentByID(&page, page.Team.Main.Agent)
	account := agentAccountOf(page, page.Team.Main.Agent+"/"+page.Team.Main.Account)
	return agent != nil && account != nil && a.agentAccountConnected(*agent, *account)
}

func (a *App) divisionHasConnections(page heyaapi.AgentsPage) bool {
	for _, agent := range page.Agents {
		for _, account := range agent.Accounts {
			if len(account.Models) > 0 && a.agentAccountConnected(agent, account) {
				return true
			}
		}
	}
	return false
}
