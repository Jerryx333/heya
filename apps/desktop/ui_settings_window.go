package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Settings opens in a window of its own (老板 「弹出来吧，做一个
// 独立的设置弹窗」), beside the main window, as a Mac app's settings do; closing
// it leaves the main window as it was.
//
// The dialogs a section opens (a question, Add phone, a new device on the
// Heya account, Feedback) are drawn in only one window: Settings' while it
// was the last of the two in front (settingsFront), the main window's
// otherwise. So a question asked from Settings shows over Settings, and one
// left open when it closes moves to the main window rather than vanishing.

// openSettings opens the Settings window on the tab chosen last, or brings
// it to the front. Any thread.
func (a *App) openSettings() {
	a.uiUpdate(func() {
		if a.syncTrialGate() {
			a.settingsOpen, a.settingsFront = true, true
			a.refreshCloud()
			return
		}
		a.settingsTab, a.agentsTool, a.agentsAdding = tabAIs, "", false
		a.aiManaging = false
		a.closeAIDetail()
		a.selectSettings()
	})
	a.showSettingsWindow()
}

// showSettingsWindow creates the window if it is not open and brings it to
// the front, from a goroutine: the gear asks while a frame is being built.
// Tests have no desktop, so no window; they draw settingsView themselves.
func (a *App) showSettingsWindow() {
	if !a.desktop && !a.web {
		return
	}
	go func() {
		a.settingsMake.Lock()
		defer a.settingsMake.Unlock()
		a.mu.Lock()
		win := a.settingsWin
		a.mu.Unlock()
		if win == nil {
			win = mygo.NewWindow(mygo.WindowOptions{
				Title:         locales.SettingsWindowTitle(),
				Width:         900,
				Height:        680,
				MinWidth:      720,
				MinHeight:     480,
				TitleBarStyle: mygo.TitleBarHidden,
				StateKey:      "settings",
				Content:       ui.View(a.settingsView),
			})
			a.mu.Lock()
			a.settingsWin = win
			a.mu.Unlock()
			win.OnFocus(func() { a.setSettingsFront(true) })
			win.OnBlur(func() { a.uiUpdate(a.shortcutPage.Left) })
			win.OnClosed(func() {
				a.mu.Lock()
				if a.settingsWin == win {
					a.settingsWin = nil
				}
				a.mu.Unlock()
				a.uiUpdate(func() {
					a.shortcutPage.Left()
					a.cloudUsers.Left()
					a.permissions.Left()
					a.checkup.Left()
					a.settingsOpen, a.settingsFront = false, false
				})
				a.invalidateWindows()
			})
		}
		win.Show()
		win.Focus()
	}()
}

// showMain brings the main window to the front, from Settings.
func (a *App) showMain() {
	if a.desktop {
		go a.openMain()
	}
}

// setSettingsFront notes which of the two windows came to the front last.
func (a *App) setSettingsFront(front bool) {
	a.uiUpdate(func() {
		a.settingsFront = front && a.settingsOpen
		if !front {
			a.cancelShortcutRecording()
		}
	})
	a.invalidateWindows()
}

// invalidateWindows redraws the main window, Settings, the feature's own
// window and the permission panel, which shuts itself once its permission
// reads granted.
func (a *App) invalidateWindows() {
	a.mu.Lock()
	main, settings, side, guide := a.win, a.settingsWin, a.sideWin, a.guideWin
	a.mu.Unlock()
	if main != nil {
		main.Invalidate()
		a.scheduleNotchRefresh(main)
	}
	if settings != nil {
		settings.Invalidate()
	}
	if side != nil {
		side.Invalidate()
	}
	if guide != nil {
		guide.Invalidate()
	}
}

// settingsView is the Settings window: the sections down the left, the one
// chosen on the right, and the dialogs while it is the window in front.
func (a *App) settingsView(c *ui.Context) {
	kit.UsePalette(c)
	kit.SetMenuFloor(0)
	locked := a.syncTrialGate()
	snapshot := a.state.Snapshot()
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Fill().Background(p.Ground).Children(func() {
		settingsTitleBar(c)
		// Signed out, Settings is the sign-in page too (: Heya is used
		// signed in; the main window shows the same).
		if a.cloud != nil && a.cloud.session == nil {
			a.dropQuestion()
			ui.Column(c).FillWidth().Grow(1).MinHeight(0).Children(func() { a.signInGate(c) }) // below the title bar, not over its height
			return
		}
		if locked {
			ui.Scroll(c).Grow(1).FillWidth().Padding(12, 28, 28, 28).Children(func() {
				a.cloudTab(c)
			})
			return
		}
		a.settingsPane(c, snapshot)
	})
	if locked {
		if a.settingsFront {
			a.questionModal(c)
		}
	} else {
		a.settingsModals(c)
	}
	// Escape shuts the window, after
	// a menu open in it; a dialog takes its own Escape first.
	c.OnShortcut(0, ui.KeyEscape, func() {
		if a.keys.recording != "" {
			a.cancelShortcutRecording()
		} else if !a.closeSettingsMenus() {
			a.closeSettings()
		}
	})
}

// settingsModals are the dialogs Settings opens. Heya 预览 shows them as Heya does
// (via).
func (a *App) settingsModals(c *ui.Context) {
	snapshot := a.state.Snapshot()
	if a.settingsTab != tabAppearance {
		a.generalAppearance.Left()
	}
	if a.settingsTab != tabAIs {
		a.aiUsage.Left()
		a.division.Left()
		a.providersPage.Left()
	}
	if a.settingsTab != tabDevices {
		a.devices.Left()
	}
	if a.settingsTab != tabFeedback {
		a.checkup.Left()
	}
	if a.settingsTab != tabPermissions {
		a.permissions.Left()
	}
	if a.settingsTab != tabCloudUsers {
		a.cloudUsers.Left()
	}
	// 添加供应商 is Settings → AI's own: drawn in this window, on that page only.
	if a.settingsTab == tabAIs {
		a.aiAddModal(c)
	} else if a.aiAdd.open || a.aiAdd.inline {
		a.closeAIAdd()
		a.agentConnect = nil
	}
	if a.settingsFront {
		a.sharedModals(c)
		a.reportModals(c)
	}
	// The go-ahead for a skill is asked on its page only: a preview that comes back after the
	// person left the tab is dropped, not sprung on them over another page.
	if a.settingsTab == tabSkills {
		a.skills.Modals(c)
	} else {
		a.skills.Left()
		if snapshot.Skills.Plan != nil {
			a.state.CancelSkillPlan()
		}
	}
}

// closeSettingsMenus shuts a seat's model menu, and says whether one was
// open.
func (a *App) closeSettingsMenus() bool {
	open := false
	for _, shown := range a.modelMenus {
		if shown != nil && *shown {
			*shown, open = false, true
		}
	}
	return open
}

// closeSettings shuts the Settings window; without one (tests), it is
// marked shut.
func (a *App) closeSettings() {
	a.shortcutPage.Left()
	a.mu.Lock()
	win := a.settingsWin
	a.mu.Unlock()
	if win != nil {
		win.Close()
		return
	}
	a.cloudUsers.Left()
	a.permissions.Left()
	a.checkup.Left()
	a.settingsOpen, a.settingsFront = false, false
}

// sharedModals are the dialogs Settings and the main window both open,
// drawn by whichever was in front last.
func (a *App) sharedModals(c *ui.Context) {
	a.teamRuleModal(c)
	a.questionModal(c)
	a.cloudAllowModal(c)
	a.cloudMergeModal(c)
}

// dropMainQuestion is a page of the main window that draws no dialog: a
// question it would show is answered no, unless Settings shows it.
func (a *App) dropMainQuestion() {
	if !a.settingsFront {
		a.dropQuestion()
	}
}

// settingsTitleBar is the strip along the top, under the window's buttons,
// the title bar being hidden: the whole of it moves the window (// 「需要能拖动」; only the column's top did before), a double click zooms it.
func settingsTitleBar(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Height(max(c.TitleBar().Height, 38)).Shrink(0).AlignItems(ui.Stretch).DragWindow().Children(func() {
		ui.Box(c).Width(settingsSideWidth).Background(p.Nav)
		ui.Box(c).Width(1).Background(p.Line)
		ui.Box(c).Grow(1)
	})
}
