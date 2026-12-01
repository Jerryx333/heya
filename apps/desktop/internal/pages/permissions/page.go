package permissions

import (
	"path/filepath"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Host connects the permissions page to the app and its native guide window.
type Host interface {
	// AppPermissions reads notification and automation status on the UI thread.
	AppPermissions() (notification, automation string, web, hasAutomation bool)
	// SendTestNotification starts a notification on the UI thread.
	SendTestNotification()
	// RequestAutomation starts the system permission check on the UI thread.
	RequestAutomation()
	// Recheck starts checks for the app and processes on the UI thread.
	Recheck()
	// RecheckProcesses starts a process check on the UI thread, including after a drag.
	RecheckProcesses()
	// ShowGuide asks the shell to open the floating guide from the UI thread.
	ShowGuide(responsible, key string)
	// CloseGuide closes the floating guide from the UI thread.
	CloseGuide()
	// Status draws a shared settings status on the UI thread.
	Status(c *ui.Context, text, state string)
	// Info draws a shared settings row on the UI thread.
	Info(c *ui.Context, label, value string, mono bool)
	// Tint calculates the settings banner background on the UI thread.
	Tint(ground, color ui.Color, share float32) ui.Color
	// GuideIcon draws the drag target icon on the UI thread.
	GuideIcon(c *ui.Context)
}

type Page struct{ host Host }

func New(h Host) *Page { return &Page{host: h} }

// Left leaves the separate System Settings guide available while it is in use.
func (*Page) Left() {}

// Settings → Permissions (「需要的权限可以做到设置里面展示，已经授权的和
// 未授权的」): what macOS grants each of heya's long-running processes, as each
// last recorded it. Granting is the owner's call, so a missing one gets a
// button to its System Settings pane, and a panel over that pane with the
// process to drag into its list:
// the list's own + asks for a path nobody remembers.
func privacyPermissions() []struct{ key, label, pane, use string } {
	return []struct{ key, label, pane, use string }{
		{"fullDiskAccess", locales.PermissionsFullDisk(), "Privacy_AllFiles", locales.PermissionsFullDiskUse()},
		{"screenRecording", locales.PermissionsScreen(), "Privacy_ScreenCapture", locales.PermissionsScreenUse()},
		{"accessibility", locales.PermissionsAccessibility(), "Privacy_Accessibility", locales.PermissionsAccessibilityUse()},
	}
}

// privacyOwner names the process for the owner: task sessions run under
// herdr-core, the daemon under node.
func privacyOwner(responsible string) string {
	switch filepath.Base(responsible) {
	case "herdr-core":
		return locales.PermissionsSession()
	case "node":
		return locales.PermissionsDaemon()
	}
	return filepath.Base(responsible)
}

// privacyWhy is whose tools count as that process, under its group's name.
func privacyWhy(responsible string) string {
	switch filepath.Base(responsible) {
	case "herdr-core":
		return locales.PermissionsSessionNote()
	case "node":
		return locales.PermissionsDaemonNote()
	}
	return ""
}

func privacyWord(status string) string {
	switch status {
	case "granted":
		return locales.PermissionsGranted()
	case "denied":
		return locales.PermissionsDenied()
	}
	return locales.PermissionsUnreadable()
}

// privacyGroups is the two processes heya always has, read or not, so a probe
// that failed shows as「还没读到」rather than as nothing. Records of other
// programs (the probe's own Python, sshd-session for commands over ssh) are
// left out: nothing of Heya's needs them
// granted, and listed they read as something still to set up.
func privacyGroups(records []appstate.Privacy) []appstate.Privacy {
	var groups []appstate.Privacy
	for _, name := range []string{"herdr-core", "node"} {
		found := false
		for _, record := range records {
			if filepath.Base(record.Responsible) == name {
				groups, found = append(groups, record), true
			}
		}
		if !found {
			groups = append(groups, appstate.Privacy{Responsible: name})
		}
	}
	return groups
}

// permissionRow is one permission: its name over what uses it, whether it
// is given (green ✓ 已给, or red 没给), and the button that goes to its
// System Settings pane. It reports the button's click.
func (page *Page) permissionRow(c *ui.Context, label, use, status, word, button string) bool {
	p := kit.Colors(c.Theme().Dark)
	clicked := false
	ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
			ui.Text(c, use).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		color := p.Ink2
		state := ""
		switch status {
		case "granted":
			color, state = p.Online, "ok"
		case "denied":
			color, state = p.Danger, "missing"
		}
		if state == "ok" || state == "missing" {
			text := locales.PermissionsGrantedShort()
			if state == "missing" {
				text = locales.PermissionsDeniedShort()
			}
			page.host.Status(c, text, state)
		} else {
			ui.Text(c, word).FontSize(kit.FontBody).TextColor(color).Shrink(0)
		}
		clicked = button != "" && kit.OutlineButton(c, button).Clicked()
	})
	return clicked
}

// permissionsTab is everything Heya uses on this Mac in one place: a
// line that says whether anything is missing, Heya.app's own (notifications,
// Automation for Ghostty), then the task sessions' and the daemon's.
func (page *Page) View(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	groups := privacyGroups(snapshot.Privacy)
	hosted := !snapshot.PrivacyNoDaemon
	for _, record := range groups {
		hosted = hosted || record.Permissions != nil
	}
	if !hosted {
		groups = nil
	}
	notify, automation, web, hasAutomation := page.host.AppPermissions()
	missing, unread := 0, 0
	count := func(status string) {
		switch status {
		case "granted":
		case "denied":
			missing++
		default:
			unread++
		}
	}
	readAt := int64(0)
	for _, record := range groups {
		if record.CheckedAt > readAt {
			readAt = record.CheckedAt
		}
		if record.Permissions == nil {
			unread++
			continue
		}
		for _, permission := range privacyPermissions() {
			count(record.Permissions[permission.key])
		}
	}
	if !web {
		count(notify)
		if hasAutomation {
			count(automation)
		}
	}
	page.PermissionsBanner(c, missing, unread, readAt)
	if !web {
		kit.SettingsSection(c, locales.PermissionsApp(), locales.PermissionsAppNote(), nil, func() {
			word, button := privacyWord(notify), ""
			switch notify {
			case "denied":
				button = locales.PermissionsOpenSettings()
			case "granted":
			default:
				word, button = locales.PermissionsNotKnown(), locales.PermissionsSendTest()
			}
			if page.permissionRow(c, locales.PermissionsNotifications(), locales.PermissionsNotificationsUse(), notify, word, button) {
				if notify == "denied" {
					c.OpenURL("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
				} else {
					page.host.SendTestNotification()
				}
			}
			if !hasAutomation {
				return
			}
			kit.NavRule(c)
			word, button = privacyWord(automation), ""
			switch automation {
			case "denied":
				button = locales.PermissionsOpenSettings()
			case "ask":
				word, button = locales.PermissionsNotAsked(), locales.PermissionsRequest()
			case "closed":
				word = locales.PermissionsAppClosed()
			}
			if page.permissionRow(c, locales.PermissionsAutomation(), locales.PermissionsAutomationUse(), automation, word, button) {
				if automation == "denied" {
					c.OpenURL("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
				} else {
					page.host.RequestAutomation()
				}
			}
		})
	}
	if !hosted {
		kit.NavGroup(c, func() {
			ui.Text(c, locales.PermissionsNoDaemon()).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.5).Pretty().Padding(12, 14)
		})
		return
	}
	for _, record := range groups {
		if record.Permissions == nil {
			kit.SettingsSection(c, privacyOwner(record.Responsible), privacyWhy(record.Responsible), nil, func() {
				page.host.Info(c, locales.PermissionsStatus(), locales.PermissionsNotRead(), false)
			})
			continue
		}
		note := privacyWhy(record.Responsible)
		if record.Responsible != "" {
			note += " · " + record.Responsible
		}
		kit.SettingsSection(c, privacyOwner(record.Responsible), note, nil, func() {
			for i, permission := range privacyPermissions() {
				if i > 0 {
					kit.NavRule(c)
				}
				status := record.Permissions[permission.key]
				button := ""
				if status == "denied" {
					button = locales.PermissionsOpenSettings()
				}
				if page.permissionRow(c, permission.label, permission.use, status, privacyWord(status), button) {
					c.OpenURL("x-apple.systempreferences:com.apple.preference.security?" + permission.pane)
					page.host.ShowGuide(record.Responsible, permission.key)
				}
			}
		})
	}
}

// PermissionsBanner is the pale strip over the page: how many are missing and
// how to give them, and when the last read was with its button.
func (page *Page) PermissionsBanner(c *ui.Context, missing, unread int, readAt int64) {
	p := kit.Colors(c.Theme().Dark)
	text := locales.PermissionsAllGranted()
	switch {
	case missing > 0:
		text = locales.SettingsPermissionsBanner(missing)
	case unread > 0:
		text = locales.PermissionsSomeUnread()
	}
	ok := missing == 0 && unread == 0 // all given: a check, not the amber !
	ground := page.host.Tint(p.Ground, p.Amber, 0.10)
	if ok {
		ground = p.Card2
	}
	ui.Row(c).FillWidth().Padding(10, 14).Gap(12).AlignItems(ui.Center).Radius(kit.RadiusBox).
		Background(ground).Border(1, p.Line).Children(func() {
		if ok {
			ui.Icon(c, kit.IconCheck).FontSize(13).TextColor(p.Online)
		} else {
			ui.Text(c, "!").FontSize(kit.FontBody).Bold().TextColor(p.Amber)
		}
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty().Grow(1).Shrink(1)
		if readAt > 0 {
			ui.Text(c, locales.PermissionsReadTime(kit.ClockOf(time.UnixMilli(readAt)))).FontSize(kit.FontCaption).TextColor(p.Ink2).Shrink(0)
		}
		if kit.OutlineButton(c, locales.PermissionsRecheck()).Clicked() {
			page.host.Recheck()
		}
	})
}

// privacyGuideView is the panel: the process as a thing to drag, where to
// drop it, and a way out. A drop asks heya to check again, and the panel goes
// once the permission reads granted.
func (page *Page) GuideView(c *ui.Context, records []appstate.Privacy, responsible, key, path string) {
	kit.UsePalette(c)
	p := kit.Colors(c.Theme().Dark)
	for _, record := range records {
		if record.Responsible == responsible && record.Permissions[key] == "granted" {
			page.host.CloseGuide()
		}
	}
	name := filepath.Base(path)
	ui.Row(c).Fill().Background(p.Ground).Border(1, p.Line).Radius(14).Padding(16).Gap(14).AlignItems(ui.Center).DragWindow().Children(func() {
		chip := ui.ButtonBase(c).Shrink(0).Padding(10, 12).Radius(kit.RadiusControl).Background(p.Card2).Border(1, p.ButtonLine).Label(locales.PermissionsDrag(name))
		if data, err := transfer.FileData(path); path != "" && err == nil {
			chip.DragData(data, transfer.DragOptions{Done: func(result transfer.Result) {
				if result.Operation != transfer.None {
					page.host.RecheckProcesses()
				}
			}})
		}
		chip.Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				page.host.GuideIcon(c)
				ui.Text(c, name).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).SingleLine()
			})
		})
		ui.Column(c).Gap(4).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, locales.PermissionsDrop(privacyLabel(key))).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
			ui.Text(c, locales.PermissionsEnable(privacyOwner(responsible))).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		if kit.OutlineButton(c, locales.PermissionsDone()).Clicked() {
			page.host.RecheckProcesses()
			page.host.CloseGuide()
		}
	})
}

func privacyLabel(key string) string {
	for _, p := range privacyPermissions() {
		if p.key == key {
			return p.label
		}
	}
	return key
}
