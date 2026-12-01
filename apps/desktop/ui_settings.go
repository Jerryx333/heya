package main

import (
	"heya/apps/desktop/locales"
	"runtime"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// Settings groups work, AI sources and devices in one window.
const (
	tabAppearance  = "appearance"
	tabDevices     = "devices"
	tabPermissions = "permissions"
	tabFeedback    = "feedback" // 体检和反馈, in both builds
	tabCloudUsers  = "cloud-users"
)

func settingsTabNames() map[string]string {
	return map[string]string{tabAIs: locales.SettingsNavAi(), tabSkills: locales.SkillsTitle(), tabDevices: locales.SettingsDevices(), tabPermissions: locales.SettingsPermissions(), tabAppearance: locales.SettingsTheme(), tabFeedback: locales.SettingsFeedback(), tabCloudUsers: locales.SettingsAllUsers()}
}

func settingsTabs(snapshot appstate.Snapshot, cloudShown bool) []string {
	tabs := []string{tabAIs, tabSkills, tabDevices}
	if cloudShown {
		tabs = append(tabs, tabCloudUsers)
	}
	if runtime.GOOS != "windows" {
		tabs = append(tabs, tabPermissions)
	}
	return append(tabs, tabAppearance)
}

// normalizeTab keeps a page that no longer has its own tab (快捷键 is in 通用
// since, 体检 and 反馈 share one page) on the page it now lives in.
func normalizeTab(tab string) string {
	switch tab {
	case "shortcuts":
		return tabAppearance
	case "doctor":
		return tabFeedback
	}
	return tab
}

// selectSettings marks Settings open, on the tab chosen last, and reads the
// seats' state anew, models too (Codex's list may have been read since).
// The window itself is openSettings'.
func (a *App) selectSettings() {
	a.settingsOpen, a.settingsFront = true, true
	a.loadPersonal()
	a.loadSwitches()
	a.refreshAgents()
	a.refreshProviders()
	ctx := a.context()
	a.refreshAccounts(ctx) // what the providers' list found on this Mac
	a.run(func() { a.state.RefreshTeam(ctx) })
	a.run(func() { a.state.RefreshSeatStatus(ctx) })
	a.run(func() { a.state.RefreshSeats(ctx) })
	a.run(func() { a.state.RefreshStandby(ctx) })
	a.run(func() { a.state.RefreshXhzPool(ctx) })
	if a.settingsTab == tabPermissions {
		a.checkPermissions(ctx)
	}
	a.refreshAccounts(ctx)
	if a.settingsTab == tabDevices {
		a.refreshCloud()
	}
	if a.settingsTab == tabSkills {
		a.run(func() { a.state.RefreshSkills(ctx) })
	}
	if a.settingsTab == tabFeedback {
		a.checkup.IncludeDiagnostics()
		a.run(func() { a.state.RefreshToolkit(ctx) })
		a.runDoctor(false)
	}
	a.cloudUsers.Refresh(false) // also finds out whether heya has the tab
	if a.settingsTab == tabCloudUsers {
		a.refreshInvites()
	}
}

// settingsButton is the gear at the foot of the left column, by the
// connection: it opens the Settings window, and is lit while that is open.
func (a *App) settingsButton(c *ui.Context, light linkLight, word string) {
	p := kit.Colors(c.Theme().Dark)
	button := ui.ButtonBase(c).Label(locales.SettingsTitle()).Tooltip(word + " · " + locales.SettingsShortcut(shortcutSymbols(a.shortcut("settings")))).Padding(5).Radius(kit.RadiusControl)
	color := p.Ink2
	switch {
	case a.settingsOpen:
		button.Background(p.AccentSoft)
		color = p.Accent
	case button.Hovered():
		button.Background(p.Card2)
		color = p.Ink
	}
	dot := map[linkLight]ui.Color{lightOnline: p.Online, lightOnTheWay: p.Amber, lightCut: p.Danger}[light]
	button.Children(func() {
		ui.Box(c).Size(17, 17).Children(func() {
			ui.Icon(c, kit.IconSettings).FontSize(15).TextColor(color)
			// The link's dot at the gear's top right ( 第 1 批), ringed by the column's ground.
			ui.Box(c).Size(8, 8).Radius(4).Background(dot).Border(1.5, p.Nav).Absolute().Top(-1).Right(-2)
		})
	})
	if button.Clicked() {
		a.openSettings()
	}
}

// settingsTabList is the column's sections: 体检和反馈 is the same page in
// both builds, the owner's 所有用户 sits by the devices.
func (a *App) settingsTabList(snapshot appstate.Snapshot) []string {
	tabs := settingsTabs(snapshot, a.cloudUsers.Shown())
	return append(tabs, tabFeedback)
}

// settingsPane: the column of sections (ui_settings_nav.go), and the chosen
// one under the fixed page header, filling the window.
func (a *App) settingsPane(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	tabs := a.settingsTabList(snapshot)
	tab := normalizeTab(a.settingsTab)
	current := 0
	for i, name := range tabs {
		if name == tab {
			current = i
		}
	}
	chosen := current
	ui.Row(c).Grow(1).FillWidth().AlignItems(ui.Stretch).Children(func() {
		a.settingsSidebar(c, tabs, &chosen)
		ui.Box(c).Width(1).FillHeight().Background(p.Line)
		ui.Column(c).Grow(1).FillHeight().Children(func() {
			if tabs[current] == tabAIs {
				w, _ := c.Size()
				ui.Column(c).Grow(1).FillWidth().Children(func() { a.aiTab(c, snapshot, w-settingsSideWidth-1) })
				return
			}
			var end func()
			if tabs[current] == tabSkills {
				end = func() { a.skills.Segment(c, snapshot.Skills.List) }
			}
			settingsPageHeader(c, tabs[current], end)
			ui.Scroll(c).Grow(1).Padding(6, 28, 28, 28).Children(func() {
				ui.Column(c).FillWidth().MaxWidth(624).Gap(22).Children(func() {
					switch tabs[current] {
					case tabSkills:
						ui.Column(c).Gap(18).FillWidth().Children(func() { a.skills.View(c, snapshot.Skills) })
					case tabPermissions:
						a.permissions.View(c, snapshot)
					case tabAppearance:
						a.generalAppearance.View(c, a.appearance, a.language)
						a.taskPageSettings(c)
						a.notchIslandSettings(c)
						a.switchesSettings(c)
						a.personalSettings(c)
						a.shortcutsSettings(c)
					case tabFeedback:
						a.checkupFeedbackTab(c)
					case tabCloudUsers:
						a.invitesSection(c)
						a.cloudUsers.View(c)
					default:
						a.devicesTab(c, snapshot)
					}
				})
			})
		})
	})
	if chosen != current {
		a.shortcutPage.Left()
		a.settingsTab = tabs[chosen]
		if a.settingsTab == tabAIs {
			a.aiManaging = false
		}
		a.agentsTool, a.agentsAdding = "", false // back on Agent shows the list
		a.runTabOpened()
	}
}

// runTabOpened reads what a tab needs when it is opened.
func (a *App) runTabOpened() {
	switch a.settingsTab {
	case tabAppearance:
		a.loadPersonal()
		a.loadSwitches()
	case tabAIs:
		a.refreshAgents()
		a.refreshProviders()
	}
	ctx := a.context()
	switch a.settingsTab {
	case tabPermissions:
		a.checkPermissions(ctx)
	case tabAIs:
		a.run(func() { a.state.RefreshTeam(ctx) })
		a.refreshAccounts(ctx)
	case tabDevices:
		a.refreshCloud()
	case tabSkills:
		a.run(func() { a.state.RefreshSkills(ctx) })
	case tabFeedback:
		a.run(func() { a.state.RefreshToolkit(ctx) })
		a.runDoctor(false)
	case tabCloudUsers:
		a.refreshInvites()
	}
}

// infoRow is a label and a value, to copy, in a group; an identifier's value
// is in monospace.
func infoRow(c *ui.Context, label, value string, mono bool) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Baseline).FillWidth().Children(func() {
		ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).Width(88)
		text := ui.Text(c, value).FontSize(kit.FontBody).TextColor(p.Ink).Selectable().Grow(1)
		if mono {
			text.Font("monospace")
		}
	})
}

// routeRow switches between the pairing address and the Heya relay;
// shown once heya's relay details are known.
func (a *App) routeRow(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
		word := locales.SettingsDirect()
		if snapshot.ViaRelay {
			word = locales.SettingsRelay()
		}
		ui.Text(c, locales.SettingsRoute()).FontSize(kit.FontBody).TextColor(p.Ink2).Width(88)
		ui.Text(c, word).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
		label, route := locales.SettingsUseRelay(), heyaapi.RouteRelay
		if snapshot.ViaRelay {
			label, route = locales.SettingsUseDirect(), heyaapi.RouteDirect
		}
		if kit.OutlineButton(c, label).Clicked() {
			a.run(func() { _ = a.state.SetRoute(route) })
		}
	})
}
