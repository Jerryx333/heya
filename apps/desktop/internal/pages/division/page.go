package division

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type Lane struct{ Key, Label, Note string }

type Host interface {
	DispatchUnsupported() bool
	Reminder(*ui.Context, heyaapi.AgentsPage)                                                // UI thread.
	HasConnections(heyaapi.AgentsPage) bool                                                  // UI thread.
	LoadUsage()                                                                             // UI thread, may read usage in the background.
	Section(*ui.Context, string, string, func())                                            // UI thread, draws the callback on UI.
	Lanes() []Lane                                                                          // UI thread.
	Assignment(*ui.Context, appstate.AgentsView, appstate.Snapshot, string, string, string) // UI thread.
	Handover(*ui.Context, appstate.Snapshot)                                                // UI thread.
	RuleSwitches(*ui.Context, appstate.TeamView, bool)                                      // UI thread.
	RulesShown(appstate.TeamView) bool                                                      // UI thread.
	Rules(*ui.Context, appstate.TeamView)                                                   // UI thread.
	MainMenu() *bool                                                                        // UI thread.
	MainMenuClosed(bool)                                                                    // UI thread.
	PickMain(*ui.Context, appstate.AgentsView, appstate.Snapshot, *bool)                    // UI thread.
}
type Page struct{ host Host }

func New(host Host) *Page { return &Page{host: host} }

// Left leaves the shared picker's lifecycle with the settings window.
func (p *Page) Left() {}

func (a *Page) View(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, simple bool) {
	pageShown := view.Page != nil && !view.Old
	unsupported := a.host.DispatchUnsupported()
	if pageShown {
		if !unsupported {
			a.host.Reminder(c, *view.Page)
		}
		if !a.host.HasConnections(*view.Page) {
			a.emptyDivision(c, view, snapshot)
			return
		}
	}
	a.host.LoadUsage()
	handover := !unsupported && !simple && snapshot.SeatStatus != nil
	if pageShown || handover {
		a.host.Section(c, locales.AgentsDivision(), locales.AgentsDivisionNote(), func() {
			wrote := false
			if pageShown {
				for _, lane := range a.host.Lanes() {
					if unsupported && lane.Key != "main" {
						continue
					}
					if wrote {
						kit.NavRule(c)
					}
					a.host.Assignment(c, view, snapshot, lane.Key, lane.Label, lane.Note)
					wrote = true
				}
			}
			if handover {
				if wrote {
					kit.NavRule(c)
				}
				a.host.Handover(c, snapshot)
			}
		})
	}
	a.host.RuleSwitches(c, snapshot.Team, simple)
	// The rules follow the division, a block as wide as it (
	// 11-20); a friend's single subscription has none.
	if !unsupported && !simple && a.host.RulesShown(snapshot.Team) {
		a.host.Rules(c, snapshot.Team)
	}
}

func (a *Page) emptyDivision(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	kit.NavGroup(c, func() {
		ui.Column(c).Padding(14).Gap(12).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.AiEmptyMain()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.AiEmptyMainNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			open := a.host.MainMenu()
			button := kit.PrimaryButton(c, locales.AiEmptyChoose()).Disabled(view.Busy)
			if button.Clicked() {
				*open = true
			}
			ui.PopoverBase(c, button, open, func(panel ui.Element) {
				panel.Padding(5).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).MinWidth(320)
				a.host.PickMain(c, view, snapshot, open)
			})
			a.host.MainMenuClosed(*open)
			for _, lane := range a.host.Lanes()[1:] {
				if a.host.DispatchUnsupported() {
					break
				}
				ui.Row(c).Gap(12).FillWidth().Children(func() {
					ui.Text(c, lane.Label).Width(92).FontSize(kit.FontBody).TextColor(p.Ink3)
					ui.Text(c, locales.AiEmptyInherit()).FontSize(kit.FontCaption).TextColor(p.Ink3)
				})
			}
		})
	})
}
