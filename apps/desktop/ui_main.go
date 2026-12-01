package main

import (
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// mainView is the main window: the pairing page until a device is paired,
// then the two columns of things waiting and tasks.
func (a *App) mainView(c *ui.Context) {
	if a.syncTrialGate() {
		a.cloudActivationPage(c)
		if !a.settingsFront {
			a.questionModal(c)
		}
		return
	}
	a.mainContent(c)
}

func (a *App) mainContent(c *ui.Context) {
	snapshot := a.state.Snapshot()
	kit.SetMenuFloor(0) // the left column sets it as it draws
	todayAllowed := false
	defer func() {
		if !todayAllowed || a.sel != selToday || a.terminalHidden {
			a.today.Left()
		}
	}()
	a.frames.draw(time.Now())
	a.imageFrame++
	// After the frame touched what it shows, so that those it left go.
	defer a.trimImages()
	defer a.keepDrafts()
	kit.UsePalette(c)
	// Over whichever page this frame draws, the first-run guide too.
	defer func() {
		if !a.settingsFront {
			a.reportModals(c)
		}
	}()
	a.completionHistory.observe(snapshot)
	if snapshot.Connection == appstate.Unpaired || snapshot.Connection == appstate.Revoked {
		a.completions = nil
	}
	a.expireFocus()
	// Heya for friends: its license agreement first.
	if agreementNeeded() {
		a.hideApp()
		a.dropMainQuestion()
		a.agreementView(c)
		return
	}
	// The pages before the two columns draw no dialogs: a question still
	// open there is no, so whoever asked it does not wait for good.
	// A friend's Heya opens on the main window, set up from inside it.
	if guide, ok := a.setupShown(snapshot); ok {
		a.hideApp()
		a.dropMainQuestion()
		a.setupView(c, guide, snapshot)
		return
	}
	// Heya is used signed in to the Heya account (「有账号才能使用
	// heya」): signed out, the window is the sign-in page alone.
	gated := a.cloud != nil && a.cloud.session == nil
	if a.signedOut.Swap(gated) != gated {
		a.updateTray()
	}
	if gated {
		a.hideApp()
		a.dropQuestion()
		a.signInGate(c)
		return
	}
	if a.windowsSetupView(c, snapshot) {
		a.hideApp()
		a.dropMainQuestion()
		return
	}

	switch snapshot.Connection {
	case appstate.Starting:
		a.hideApp()
		a.dropMainQuestion()
		ui.Column(c).Fill().Background(kit.Colors(c.Theme().Dark).Ground)
		return
	case appstate.Unpaired, appstate.Revoked:
		a.hideApp()
		a.dropMainQuestion()
		a.pairingView(c, snapshot)
		return
	case appstate.WaitingForOwner:
		a.hideApp()
		a.dropMainQuestion()
		a.pairingView(c, snapshot)
		return
	case appstate.Locked:
		a.hideApp()
		a.dropMainQuestion()
		a.lockedView(c, snapshot)
		return
	}
	todayAllowed = true
	dx, dy := a.featureOffset(c)
	ui.Column(c).Fill().Translate(dx, dy).Children(func() {
		a.alertBars(c, snapshot.Alerts)
		// The page takes only the height left below alerts. A full-height
		// row can keep its sidebar's content height and push the footer out.
		ui.Row(c).FillWidth().Grow(1).FocusRing(false).Bind(&a.blur).Children(func() {
			a.navColumn(c, snapshot)
			a.rightPane(c, snapshot)
			a.sidePane(c)
		})
	})
	a.navResizer(c)
	a.shortcuts(c, snapshot)
	a.expireFindSpot(c)
	a.findModal(c, snapshot)
	a.childRecordModal(c, snapshot)
	a.previewModal(c)
	a.arrivalsToast(c)
	a.featureOverlays(c)
	// A skill's preview is confirmed in Settings (settingsView); one left when it shut is dropped.
	if !a.settingsOpen && snapshot.Skills.Plan != nil {
		a.state.CancelSkillPlan()
	}
	if !a.settingsFront {
		a.sharedModals(c)
	}
}

// expireFocus drops the ring of a card jumped to, two seconds later.
func (a *App) expireFocus() {
	if a.focusEventID == 0 {
		return
	}
	if a.now().After(a.focusUntil) {
		a.focusEventID = 0
		a.focusArmed = false
	}
}

// rightPane shows what the left column chose. While a button or a field in
// it has the focus, the arrows are theirs: they do not walk the left column.
func (a *App) rightPane(c *ui.Context, snapshot appstate.Snapshot) {
	a.followApps()
	if a.sel != selHighlights {
		a.highlights.Left()
	}
	if a.sel != selOutputs {
		a.files.Left()
	}
	if a.sel != selProjects {
		a.projects.Left()
	}
	if a.sel != selTodos {
		a.todos.Left()
	}
	if a.sel != selResearch {
		a.research.Left()
	}
	if a.sel != selGitHub {
		a.github.Left()
	}
	pane := ui.Column(c).Grow(1).FillHeight()
	pane.Children(func() {
		switch {
		case highlightsPart(a.sel) >= 0:
			a.highlightsFrame(c, snapshot) // 要处理 · 今天 · 成果
		case strings.HasPrefix(a.sel, selAppPrefix):
			a.appPane(c)
		case strings.HasPrefix(a.sel, "session:"):
			a.ownerSessionPane(c, snapshot)
		case strings.HasPrefix(a.sel, "review:"):
			a.reviewPane(c, snapshot)
		case a.sel == selAutopilot:
			a.autopilotReportPane(c)
		case a.sel == selToday:
			a.todayPane(c)
		case a.sel == selHighlights:
			a.highlightsPane(c, snapshot)
		case a.sel == selChat:
			a.chatPane(c, snapshot)
		case a.selectedTask() != 0:
			a.taskPageAndBoard(c, snapshot)
		default:
			a.newTaskPane(c, snapshot)
		}
	}).OnShortcut(0, ui.KeyDown, func() {}).OnShortcut(0, ui.KeyUp, func() {})
}

// shortcuts are the window's keys the focused control leaves: Up and Down
// walk the left column, Escape shuts a menu or leaves the box. ⌘N and ⌘1 are the menu's too;
// these take them when the menu does not.
func (a *App) shortcuts(c *ui.Context, snapshot appstate.Snapshot) {
	c.OnShortcut(0, ui.KeyDown, func() { a.navStep(c, snapshot, 1) })
	c.OnShortcut(0, ui.KeyUp, func() { a.navStep(c, snapshot, -1) })
	c.OnShortcut(0, ui.KeyEscape, func() { a.escape(c) })
	// The owner's keys from 快捷键, as the menu's (: they were written in).
	a.onKey(c.OnShortcut, "nextNeeds", func() { a.nextNeeds(snapshot) })
	a.onKey(c.OnShortcut, "newTask", a.newTask)
	a.onKey(c.OnShortcut, "highlights", a.selectHighlights)
	a.onKey(c.OnShortcut, "today", a.selectToday)
	a.onKey(c.OnShortcut, "search", func() { a.openFind(false) })
	a.onKey(c.OnShortcut, "findInConversation", func() { a.openFind(true) })
}

// navStep chooses the row above or below, and the focus comes along, so
// Enter opens it and Tab goes on from there.
func (a *App) navStep(c *ui.Context, snapshot appstate.Snapshot, step int) {
	a.navMove(snapshot, step)
	a.arrowed = true
	a.navFocus.Focus(c)
}

// escape is Escape that nothing focused took: an open menu shuts first (its
// popover takes the key itself unless a field has it), then the box lets go
// of the focus, so the arrows walk the column. It never leaves the task or session shown (老板 「esc 关闭
// 大图……然后不要关闭会话，无论有没有打开图」): it shuts a menu, or leaves
// the box, and the page stays.
func (a *App) escape(c *ui.Context) {
	if a.closeMenus() {
		return
	}
	a.blur.Focus(c)
}

// leaveOnEscape lets Escape in a field with words in it leave the field, the
// words kept, before Escape goes back to a new task.
func (a *App) leaveOnEscape(c *ui.Context, field ui.Element, text string) ui.Element {
	if strings.TrimSpace(text) != "" {
		field.OnShortcut(0, ui.KeyEscape, func() {
			if !a.closeMenus() {
				a.blur.Focus(c)
			}
		})
	}
	return field
}

// closeMenus shuts the new task's menus, and says whether one was open.
func (a *App) closeMenus() bool {
	open := a.dirMenu || a.seatMenu || a.dispatchMenu
	a.dirMenu, a.seatMenu, a.dispatchMenu, a.dispatchRole = false, false, false, ""
	return open
}

// confirmUnpair asks first: deleting the credentials cannot be undone
// without pairing again.
func (a *App) confirmUnpair() {
	a.run(func() {
		if !a.askText(func() kit.Question {
			return kit.Question{Danger: true, Title: locales.MainUnpair(), Message: locales.MainUnpairQuestion(), Detail: locales.MainUnpairDetail(), Yes: locales.MainUnpair()}
		}) {
			return
		}
		_ = a.state.Unpair()
	})
}

// relative is the task list's age, with the App's clock.
func (a *App) relative(ms int64) string { return relativeText(ms, a.now()) }

func (a *App) mainWindow() *mygo.Window {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.win
}
