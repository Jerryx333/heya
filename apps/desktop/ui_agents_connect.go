package main

import (
	"context"
	"os"
	"slices"
	"strings"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// One connection belongs to one open assignment picker. Closing/back cancels
// its UI continuation; it never cancels an account's browser authentication.
type agentConnectFlow struct {
	key, stage, agent, failure string
	names                      []string
	refreshing                 bool
	started                    bool
	picked                     heyaapi.AgentPick
	deadline, next             time.Time
}

func (a *App) agentConnectTools(c *ui.Context, page *heyaapi.AgentsPage, busy bool) {
	if page == nil || a.dispatchUnsupported() {
		return
	}
	for _, tool := range page.Connectable {
		// Tools this system does not support are listed as such, with nothing to add ( 第 4 步).
		if tool.Unsupported {
			kit.TeamText(c, tool.Label+" · "+locales.AgentsWindowsUnsupported())
			continue
		}
		if tool.InstallHint == "" || tool.Installed == nil {
			continue
		}
		if tool.Kind == "app" {
			// Each App's notes go under its own row, not above it where they read as the previous App's.
			switch {
			case !*tool.Installed:
				kit.TeamText(c, locales.AgentsAppInstall(tool.Label))
			case a.state.AccountsView().Working == "add:tool:"+tool.ID:
				kit.TeamText(c, tool.Label+" · "+locales.AgentsAppTesting())
			default:
				if agentChoiceItem(c, tool.Label, locales.CommonAdd(), false) && !busy {
					ctx := a.context()
					a.run(func() {
						a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "tool", Tool: tool.ID})
						a.state.RefreshAgents(ctx)
					})
				}
			}
			if tool.ID == "doubao" {
				kit.TeamText(c, locales.AgentsAppTextOnly())
			} else if *tool.Installed && !tool.ReadOnlyOK {
				kit.TeamText(c, locales.AgentsAppDispatchOnly())
			}
			continue
		}
		switch {
		case !*tool.Installed:
			kit.TeamText(c, tool.InstallHint)
			if agentChoiceItem(c, tool.Label, locales.CommonCopy(), false) {
				c.WriteClipboard(tool.InstallHint)
			}
		case tool.VersionError != "":
			min, max, ok := strings.Cut(tool.DispatchRange, " ")
			if ok && strings.HasPrefix(min, ">=") && strings.HasPrefix(max, "<") {
				kit.TeamText(c, locales.AgentsToolUnsupported(tool.Label, min[2:], max[1:]))
			} else {
				// Older daemons supplied version errors only for Qwen Code.
				kit.TeamText(c, locales.AgentsQwenUnsupported())
			}
		case tool.SignedIn == nil || !*tool.SignedIn:
			kit.TeamText(c, tool.LoginHint)
			if kit.CompactOutlineButton(c, locales.CommonRetry()).Disabled(busy).Clicked() {
				ctx := a.context()
				a.run(func() { a.state.RefreshAgents(ctx) })
			}
		default:
			if agentChoiceItem(c, tool.Label, locales.CommonAdd(), false) && !busy {
				ctx := a.context()
				a.run(func() {
					a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "tool", Tool: tool.ID})
					a.state.RefreshAgents(ctx)
				})
			}
		}
	}
}

func (a *App) agentConnectOptions(c *ui.Context, page heyaapi.AgentsPage, key string, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	menuRule(c)
	ui.Text(c, locales.AiConnectLocal()).FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(2, 13) // lined up with the search and the groups
	a.agentConnectTools(c, &page, busy || a.state.AccountsView().Working != "")
	tools := slices.Clone(page.Agents)
	for _, cli := range page.Connectable {
		if cli.ID != "agy" {
			continue
		}
		if i := slices.IndexFunc(tools, func(row heyaapi.AgentRow) bool { return row.ID == cli.ID }); i >= 0 {
			if cli.Installed != nil {
				tools[i].Installed = cli.Installed
			}
			if cli.SignedIn != nil {
				tools[i].SignedIn = cli.SignedIn
			}
		} else {
			tools = append(tools, cli)
		}
	}
	if list := a.state.AccountsView().List; list != nil {
		for _, cli := range list.Local {
			id := ""
			if cli.Kind == "chatgpt" {
				id = "codex"
			}
			if cli.Kind == "claude" {
				id = "claude-code"
			}
			if id != "" && cli.Found && !slices.ContainsFunc(tools, func(agent heyaapi.AgentRow) bool { return agent.ID == id }) {
				found := true
				tools = append(tools, heyaapi.AgentRow{ID: id, Label: cli.CLI, Installed: &found, SignedIn: cli.SignedIn})
			}
		}
	}
	for _, agent := range tools {
		if agent.ID == "agy" {
			if agent.Installed != nil && !*agent.Installed || agent.SignedIn != nil && *agent.SignedIn {
				continue
			}
		} else if agent.Installed == nil || !*agent.Installed || agent.SignedIn == nil || *agent.SignedIn {
			continue
		}
		if agent.ID != "codex" && agent.ID != "claude-code" && agent.ID != "agy" {
			continue
		}
		label, action := kit.Fallback(agent.Label, agent.ID), locales.AiConnectGo()
		if agent.ID == "agy" {
			label, action = firstrun.AgyCLI.Label, locales.AiConnectTerminalLogin()
		}
		if agentChoiceItem(c, label, action, false) && !busy {
			f := &agentConnectFlow{key: key, stage: "login", agent: agent.ID, deadline: a.now().Add(11 * time.Minute)}
			a.agentConnect = f
			if agent.ID == "agy" {
				f.deadline = a.now().Add(15 * time.Minute)
				ctx := a.context()
				a.run(func() {
					err := openLocalAgyLogin(ctx)
					a.uiUpdate(func() {
						f.started = err == nil
						if err != nil {
							f.failure = err.Error()
						}
					})
				})
			} else if agent.ID == "claude-code" {
				f.started = true
				home, _ := os.UserHomeDir()
				if err := openInTerminal(doctorLoginCommand(heyaapi.DoctorCheck{Data: map[string]any{"agent": "claude"}}), "heya", home); err != nil {
					f.failure = locales.AiConnectTerminalFailed()
				}
			} else {
				ctx := a.context()
				a.run(func() {
					a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "chatgpt"})
					accounts := a.state.AccountsView()
					a.uiUpdate(func() {
						if a.agentConnect != f {
							return
						}
						f.started = true
						if accounts.Error != "" {
							f.failure = accounts.Error
						}
						if accounts.List != nil && accounts.List.Login != nil {
							f.names = []string{accounts.List.Login.Name}
						}
					})
				})
			}
		}
	}
	menuRule(c)
	if kit.CompactOutlineButton(c, locales.AiConnectKey()).Disabled(busy).Clicked() {
		a.agentConnect = &agentConnectFlow{key: key, stage: "api"}
		a.openAIAdd()
		a.aiAdd.inline = true
		flow := a.agentConnect
		a.aiAdd.onAdded = func(added heyaapi.AddedAIProvider) {
			if a.agentConnect == flow {
				flow.stage, flow.names = "select", added.Accounts
			}
		}
	}
}

func (a *App) agentConnectPanel(c *ui.Context, page heyaapi.AgentsPage, snapshot appstate.Snapshot, key string, current heyaapi.AgentPick, open *bool, used func(heyaapi.AgentPick) bool, busy bool, save func(heyaapi.AgentPick)) bool {
	f := a.agentConnect
	if f == nil || f.key != key {
		ui.Text(c, locales.AiConnectReady()).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink3).Padding(2, 13)
		return false
	}
	ui.Column(c).Width(aiAddWidth).Gap(12).Padding(8).Children(func() {
		if kit.AccentTextButton(c, locales.AiConnectBack()).AlignSelf(ui.Start).Clicked() {
			a.closeAIAdd()
			a.agentConnect = nil
			return
		}
		if f.stage == "api" {
			if !a.aiAdd.open {
				a.agentConnect = nil
				return
			}
			if a.aiAdd.custom || a.aiAdd.preset != nil {
				a.aiAddFormStep(c)
			} else {
				a.aiAddPickStep(c)
			}
			if f.stage == "api" && !a.aiAdd.open {
				a.closeAIAdd()
				a.agentConnect = nil
			}
			return
		}
		accounts := a.state.AccountsView()
		if f.stage == "login" {
			if f.agent == "agy" {
				kit.TeamText(c, locales.OnboardingAgyLoginNote())
			} else {
				kit.TeamText(c, locales.AisSigningIn())
			}
			if f.agent != "agy" && accounts.Error != "" {
				f.failure = accounts.Error
			}
			if accounts.List != nil && accounts.List.Login != nil && accounts.List.Login.State == "failed" && slices.Contains(f.names, accounts.List.Login.Name) {
				f.failure = locales.AisSignInFailed()
			}
			if !a.now().Before(f.deadline) {
				f.failure = locales.AiConnectTimedOut()
			}
			if (f.agent != "agy" || f.started) && f.failure == "" && !f.refreshing && !a.now().Before(f.next) {
				f.refreshing = true
				ctx := a.context()
				a.run(func() {
					if f.agent != "agy" {
						a.state.RefreshAccounts(ctx)
					}
					if f.agent == "claude-code" {
						if list := a.state.AccountsView().List; list != nil {
							for _, cli := range list.Local {
								if cli.Kind == "claude" && cli.Found && cli.SignedIn != nil && *cli.SignedIn && !cli.Added {
									a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "claude", Local: true})
									break
								}
							}
						}
					}
					a.state.RefreshAgents(ctx)
					a.uiUpdate(func() {
						if a.agentConnect == f {
							f.refreshing = false
							f.next = a.now().Add(2 * time.Second)
						}
					})
				})
			}
			if f.failure == "" {
				c.After(2 * time.Second)
			}
		}
		if f.failure != "" {
			kit.ErrorRowWith(c, f.failure, "", func() {
				if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
					a.agentConnect = nil
				}
			})
			return
		}
		if f.stage == "saving" {
			view := a.state.AgentsView()
			if view.Busy {
				return
			}
			if view.Error != "" || view.Conflict {
				kit.ErrorRow(c, locales.AiConnectSaveFailed())
				if view.Error != "" {
					kit.ErrorRow(c, view.Error)
				} else if view.Conflict {
					kit.TeamText(c, locales.AgentsConflict())
				}
				if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
					f.stage = "select"
					if f.agent != "" {
						f.stage = "login"
					}
				}
				return
			}
			lane := strings.TrimPrefix(strings.TrimPrefix(key, "primary:"), "backup:")
			plan := agentLanePlan(page, lane)
			saved := plan.Primary.Pick != nil && *plan.Primary.Pick == f.picked
			if strings.HasPrefix(key, "backup:") {
				saved = slices.Contains(plan.Backups, f.picked)
			}
			if saved {
				*open = false
				a.agentConnect = nil
				a.agentConnectedAt = a.now()
				a.agentConnectedLane = lane
				a.agentConnectedName = agentPickLabel(page, f.picked)
				c.After(time.Millisecond)
			}
			return
		}
		// Only a returned credential or the selected signed-in tool can complete
		// this flow. Never pick an arbitrary newly visible account by its label.
		for _, pick := range agentChoices(page) {
			agent := agentByID(&page, pick.Agent)
			account := agentAccountOf(page, pick.Agent+"/"+pick.Account)
			if agent == nil || account == nil || !a.agentAccountConnected(*agent, *account) || busy || used != nil && used(pick) {
				continue
			}
			if f.stage == "select" && !slices.Contains(f.names, account.Credential) {
				continue
			}
			if f.stage == "login" && f.agent == "agy" && (pick.Account != "google" || agent.SignedIn == nil || !*agent.SignedIn) {
				continue
			}
			if f.stage == "login" && (!f.started || pick.Agent != f.agent || f.agent == "codex" && (!slices.Contains(f.names, account.Credential) || !connectedCredential(accounts, account.Credential)) || f.agent == "claude-code" && (account.APIHost != "" || agent.SignedIn == nil || !*agent.SignedIn)) {
				continue
			}
			lane := strings.TrimPrefix(strings.TrimPrefix(key, "primary:"), "backup:")
			if !slices.ContainsFunc(a.agentPickChoices(page, lane, snapshot), func(choice pickChoice) bool {
				return choice.account == pick.Agent+"/"+pick.Account && choice.model == pick.Model && !choice.off
			}) {
				continue
			}
			previous := current
			if primary := agentLanePlan(page, lane).Primary.Pick; primary != nil {
				previous = *primary
			}
			if strings.HasPrefix(key, "backup:") {
				plan := agentLanePlan(page, lane)
				plan.Backups = append(slices.Clone(plan.Backups), pick)
				a.saveAgentBackups(page, lane, plan)
			} else {
				a.saveConnectedPrimary(page, lane, previous, pick)
			}
			f.stage, f.picked = "saving", pick
			return
		}
		if f.stage == "select" {
			kit.TeamText(c, locales.AiConnectNoPick())
		}
	})
	return true
}

func (a *App) saveConnectedPrimary(page heyaapi.AgentsPage, lane string, current, pick heyaapi.AgentPick) {
	plan := agentLanePlan(page, lane)
	backups := slices.DeleteFunc(slices.Clone(plan.Backups), func(p heyaapi.AgentPick) bool { return p == pick || p == current })
	if current.Agent != "" && current != pick {
		backups = append([]heyaapi.AgentPick{current}, backups...)
	}
	if backups == nil {
		backups = []heyaapi.AgentPick{}
	}
	if lane == "main" {
		a.saveAgents(heyaapi.AgentsChange{Rev: page.Rev, Main: &pick, MainBackups: &backups})
		return
	}
	plan.Primary, plan.Backups = heyaapi.AgentAssignment{Kind: "pick", Pick: &pick}, backups
	a.saveAgentLane(page, lane, plan)
}

func openLocalAgyLogin(ctx context.Context) error {
	return firstrun.New(firstrun.Options{OpenAgy: openAgyTerminal}).OpenAgyLogin(ctx)
}

// Subscription login belongs to its credential; an API key remains usable
// when the CLI's unrelated local subscription is signed out.
func connectedCredential(accounts appstate.AccountsView, credential string) bool {
	old := oldAccountFor(accounts.List, credential)
	return old != nil && old.SignedIn != nil && *old.SignedIn
}
func (a *App) agentAccountConnected(agent heyaapi.AgentRow, account heyaapi.AgentAccount) bool {
	if account.Cost == "metered" || account.Cost == "free" || account.APIHost != "" {
		return true
	}
	if a.state == nil {
		return agent.SignedIn == nil || *agent.SignedIn
	}
	if old := oldAccountFor(a.state.AccountsView().List, account.Credential); old != nil && old.SignedIn != nil {
		return *old.SignedIn
	}
	return agent.SignedIn == nil || *agent.SignedIn
}
