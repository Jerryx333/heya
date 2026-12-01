package main

import (
	"context"
	"os"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
)

// ghosttyBundle is the app Open in Terminal sends Apple Events to.
const ghosttyBundle = "com.mitchellh.ghostty"

// checkPermissions is what opening Permissions does: the daemons check
// themselves again, and Heya reads its own Automation grant. Nothing here
// makes macOS ask the owner anything.
func (a *App) checkPermissions(ctx context.Context) {
	a.run(func() { a.state.CheckPrivacy(ctx) })
	a.checkAutomation(false)
}

// recheckPermissionsOnReturn reads again when Heya comes back to the front on
// Permissions, or with the drag panel up: the owner went to System Settings and
// switched one on there (: it stayed「未授权」until Permissions was opened again).
func (a *App) recheckPermissionsOnReturn(front bool) {
	a.mu.Lock()
	guide := a.grant.responsible != ""
	a.mu.Unlock()
	if front && (a.settingsOpen && a.settingsTab == tabPermissions || guide) {
		a.checkPermissions(a.context())
	}
}

// checkAutomation reads whether Heya may drive Ghostty, off the main thread;
// with ask, macOS puts its question first when it has not yet.
func (a *App) checkAutomation(ask bool) {
	if a.automation == nil {
		return
	}
	go func() {
		status := a.automation(ghosttyBundle, ask)
		a.mu.Lock()
		a.automationState = status
		a.mu.Unlock()
		a.invalidateWindows()
	}()
}

// privacyGuide is what the panel over System Settings asks for: this
// process into that permission's list.
type privacyGuide struct{ responsible, key, label string }

// privacyDragPath is the file System Settings takes for a process: the app it
// is in, when it is in one (Python.app), the program itself otherwise. "" when
// it is not on this Mac's disk, and there is nothing to drag.
func privacyDragPath(responsible string) string {
	if !filepath.IsAbs(responsible) {
		return ""
	}
	if _, err := os.Stat(responsible); err != nil {
		return ""
	}
	if i := strings.LastIndex(responsible, ".app/"); i >= 0 {
		return responsible[:i+len(".app")]
	}
	return responsible
}

const privacyGuideWidth, privacyGuideHeight = 460, 124

// showPrivacyGuide floats the panel at the foot of the screen, clear of
// System Settings, which opens in the middle. Without a file to drag, or a
// desktop (tests draw privacyGuideView themselves), no panel.
func (a *App) showPrivacyGuide(guide privacyGuide) {
	if privacyDragPath(guide.responsible) == "" {
		return
	}
	a.mu.Lock()
	a.grant = guide
	a.mu.Unlock()
	if !a.desktop {
		return
	}
	go func() {
		a.settingsMake.Lock()
		defer a.settingsMake.Unlock()
		a.mu.Lock()
		win := a.guideWin
		a.mu.Unlock()
		if win == nil {
			area := mygo.Screen.PrimaryDisplay().WorkArea
			win = mygo.NewWindow(mygo.WindowOptions{
				Title:         locales.PermissionsGuideTitle(),
				Width:         privacyGuideWidth,
				Height:        privacyGuideHeight,
				X:             area.X + (area.Width-privacyGuideWidth)/2,
				Y:             area.Y + area.Height - privacyGuideHeight - 48,
				Frameless:     true,
				CornerRadius:  14,
				DisableResize: true,
				Panel:         true,
				Content:       ui.View(a.privacyGuideView),
			})
			a.mu.Lock()
			a.guideWin = win
			a.mu.Unlock()
			win.OnClosed(func() {
				a.mu.Lock()
				if a.guideWin == win {
					a.guideWin = nil
				}
				a.mu.Unlock()
			})
		}
		win.Invalidate()
		win.ShowInactive()
	}()
}

func (a *App) closePrivacyGuide() {
	a.mu.Lock()
	win := a.guideWin
	a.mu.Unlock()
	if win != nil {
		win.Close()
	}
}

func (a *App) privacyGuideView(c *ui.Context) {
	a.mu.Lock()
	guide := a.grant
	a.mu.Unlock()
	a.permissions.GuideView(c, a.state.Snapshot().Privacy, guide.responsible, guide.key, privacyDragPath(guide.responsible))
}

type permissionsHost struct{ a *App }

func (h permissionsHost) AppPermissions() (string, string, bool, bool) {
	h.a.mu.Lock()
	defer h.a.mu.Unlock()
	return h.a.notifyState, h.a.automationState, h.a.web, h.a.automation != nil
}

func (h permissionsHost) SendTestNotification() { h.a.sendTestNotification() }
func (h permissionsHost) RequestAutomation()    { h.a.checkAutomation(true) }
func (h permissionsHost) Recheck()              { h.a.checkPermissions(h.a.context()) }
func (h permissionsHost) RecheckProcesses() {
	ctx := h.a.context()
	h.a.run(func() { h.a.state.CheckPrivacy(ctx) })
}
func (h permissionsHost) ShowGuide(responsible, key string) {
	h.a.showPrivacyGuide(privacyGuide{responsible, key, ""})
}
func (h permissionsHost) CloseGuide()                            { h.a.closePrivacyGuide() }
func (permissionsHost) Status(c *ui.Context, text, state string) { settingsStatus(c, text, state) }
func (permissionsHost) Info(c *ui.Context, label, value string, mono bool) {
	infoRow(c, label, value, mono)
}
func (permissionsHost) Tint(ground, color ui.Color, share float32) ui.Color {
	return tint(ground, color, share)
}
func (permissionsHost) GuideIcon(c *ui.Context) { navIcon(c, kit.IconFolder, true) }
