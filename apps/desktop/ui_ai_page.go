package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI opens on division; account management is a nested page.

// aiBodyPadding is the body's padding at its left and at its right.
const aiBodyPadding = 24

// aiTab is the whole AI page in a content area width wide.
func (a *App) aiTab(c *ui.Context, snapshot appstate.Snapshot, width float32) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Grow(1).FillWidth().Children(func() {
		ui.Row(c).FillWidth().Padding(16, 24).Gap(12).AlignItems(ui.Center).Children(func() {
			if a.aiManaging {
				if kit.AccentTextButton(c, locales.AgentsSegDivision()).Clicked() {
					a.aiManaging = false
					a.closeAIDetail()
				}
				ui.Text(c, "›").TextColor(p.Ink3)
				ui.Text(c, locales.AiConnectedTitle()).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong)
			} else {
				settingsHeadingTitle(c, p, tabAIs) // it grows itself: a spacer beside it took half the room and wrapped its note
				if kit.AccentTextButton(c, locales.AiManageLink()).Clicked() {
					a.openAIManagement()
				}
			}
		})
		ui.Box(c).FillWidth().Height(1).Shrink(0).Background(p.Line)
		if !a.aiManaging {
			a.aiUsage.Left()
			a.providersPage.Left()
			aiPageBody(c, func() {
				a.aiMainMeteredNote(c)
				view := a.state.AgentsView()
				if view.Conflict {
					kit.TeamText(c, locales.AgentsConflict())
				}
				for _, err := range []string{view.Error, snapshot.Team.Error, a.state.AccountsView().Error, snapshot.SeatError} {
					if err != "" {
						kit.ErrorRow(c, err)
					}
				}
				if view.Old {
					kit.ErrorRow(c, locales.AgentsOldBackend())
				} else if view.Page == nil {
					kit.TeamText(c, locales.AisLoading())
				}
				a.division.View(c, view, snapshot, a.reports != "" && singleSubscription(snapshot.Team))
				accounts, agents := len(a.aiProviderRows(snapshot, view, a.state.AccountsView(), a.state.ProvidersView())), 0
				if view.Page != nil {
					for _, agent := range view.Page.Agents {
						for _, account := range agent.Accounts {
							if a.agentAccountConnected(agent, account) {
								agents++
								break
							}
						}
					}
				}
				if kit.OutlineButton(c, locales.AiConnectedSummary(accounts, agents)).FillWidth().Clicked() {
					a.openAIManagement()
				}
			})
			return
		}
		a.division.Left()
		chosen := agentSegmentOf(a.agentsSegments(snapshot), a.agentsSeg)
		ui.Row(c).Padding(12, 24).Children(func() { a.agentsSegmentBar(c, a.agentsSegments(snapshot), &chosen) })
		if chosen != agentSegProviders {
			a.providersPage.Left()
		}
		if chosen == agentSegUsage {
			a.aiUsage.Wanted(chosen != a.agentsSeg)
		} else {
			a.aiUsage.Left()
		}
		if chosen != a.agentsSeg {
			a.agentsSeg = chosen
			a.agentsAdding = false
			a.closeAIDetail()
			if chosen == agentSegProviders {
				a.refreshProviders()
			}
		}
		switch chosen {
		case agentSegProviders:
			a.aiProvidersBody(c, snapshot)
		case agentSegUsage:
			a.aiUsage.View(c, width, aiBodyPadding)
		default:
			aiPageBody(c, func() { a.agentsTab(c, snapshot) })
		}
	})
}

// aiPageBody is a segment's body, scrolling.
func aiPageBody(c *ui.Context, main func()) {
	ui.Scroll(c).Grow(1).FillWidth().Children(func() {
		ui.Column(c).FillWidth().Padding(16, aiBodyPadding, 24, aiBodyPadding).Gap(16).Children(func() {
			main()
		})
	})
}

func (a *App) openAIManagement() {
	a.aiManaging = true
	a.agentsSeg = agentSegProviders
	a.closeAIDetail()
	a.refreshProviders()
}

// The division first screen explains when the default main is billed by use.
func (a *App) aiMainMeteredNote(c *ui.Context) {
	page := a.state.AgentsView().Page
	if page == nil || !page.MainAutoMetered {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, locales.AisMainMetered(agentPickLabel(*page, page.Team.Main))).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty().FillWidth().Padding(10, 14).Background(p.AccentSoft)
}
