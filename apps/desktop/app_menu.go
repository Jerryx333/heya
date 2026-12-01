package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"

	"heya/apps/desktop/locales"
)

func (a *App) appMenu(updates bool) *mygo.Menu {
	return mygo.NewMenu(a.menuItems(updates))
}

// trialMenuAction guards menu items and their accelerators, including menus
// that were already open when the local trial clock ran out.
func (a *App) trialMenuAction(action func()) func(*mygo.MenuItem, *mygo.Window) {
	return func(*mygo.MenuItem, *mygo.Window) {
		if a.trialExpired() {
			if a.desktop {
				a.openMain()
			}
			return
		}
		action()
	}
}

// menuItems are the menu bar's menus, Help in a build that sends reports.
func (a *App) menuItems(updates bool) []*mygo.MenuItem {
	items := append([]*mygo.MenuItem{
		appMenuItem(updates),
		{Label: locales.MenuFile(), Submenu: []*mygo.MenuItem{
			{Label: locales.MenuNewTask(), Accelerator: "CmdOrCtrl+N", Click: a.trialMenuAction(a.openNewTask)},
			{Label: locales.MenuNextNeeds(), Accelerator: "CmdOrCtrl+J", Click: a.trialMenuAction(a.openNextNeeds)},
			{Label: locales.MenuHighlights(), Accelerator: "CmdOrCtrl+1", Click: a.trialMenuAction(a.openHighlights)},
			{Label: locales.MenuToday(), Accelerator: "CmdOrCtrl+2", Click: a.trialMenuAction(a.openToday)},
			{Label: "English", Accelerator: "CmdOrCtrl+E", Click: a.trialMenuAction(a.openSideToggle)},
			{Label: a.openHeyaShortcutLabel(), Accelerator: "CmdOrCtrl+0", Click: func(*mygo.MenuItem, *mygo.Window) { a.openMain() }},
			mygo.Separator(),
			{Label: locales.MenuSearch(), Accelerator: "CmdOrCtrl+K", Click: a.trialMenuAction(func() { a.openFindWindow(false) })},
			{Label: locales.MenuFindInConversation(), Accelerator: "CmdOrCtrl+F", Click: a.trialMenuAction(func() { a.openFindWindow(true) })},
			mygo.Separator(),
			{Label: locales.MenuSettings(), Accelerator: "CmdOrCtrl+,", Click: func(*mygo.MenuItem, *mygo.Window) { a.openSettings() }},
			mygo.Separator(),
			{Role: mygo.RoleClose},
		}},
		{Role: mygo.RoleEditMenu},
		windowMenu(),
	}, a.helpMenus()...)
	a.keys.menus = map[string]*mygo.MenuItem{}
	index := 0
	for _, item := range items[1].Submenu {
		if item.Accelerator == "" {
			continue
		}
		id := shortcutDefaults[index].id
		index++
		a.keys.menus[id] = item
		item.Accelerator = a.shortcut(id)
		if a.keys.recording != "" {
			item.Accelerator = ""
		}
	}
	if runtime.GOOS == "windows" {
		settings := a.keys.menus["settings"]
		file := items[1]
		for i, item := range file.Submenu {
			if item == settings {
				file.Submenu = append(file.Submenu[:i], file.Submenu[i+2:]...)
				break
			}
		}
		items[0], items[2], items[3] = windowsMenus(settings)
		for _, item := range items[4:] {
			item.Label, item.Role = locales.WindowsMenuHelp(), ""
		}
	}
	return items
}

// windowMenu is the system's Window menu with Full Screen on ⌃⌘F, as in
// Chrome: ⌘M minimizes, ⌃⌘F fills the screen and gives it back.
func windowMenu() *mygo.MenuItem {
	return &mygo.MenuItem{Role: mygo.RoleWindowMenu, Submenu: []*mygo.MenuItem{
		{Role: mygo.RoleMinimize},
		{Role: mygo.RoleZoom},
		{Role: mygo.RoleToggleFullScreen},
		mygo.Separator(),
		{Role: mygo.RoleFront},
	}}
}

// appMenuItem is the app's own menu: the system's, and in a build that can
// update itself (Heya for friends) the same items with "Check for
// Updates…" after About, which opens mygo's update window (in the system's
// language). The item is Heya's own, labelled from the catalogs: mygo's
// updater.MenuItem asks the main thread for the language as it is made.
func appMenuItem(updates bool) *mygo.MenuItem {
	if !updates {
		return &mygo.MenuItem{Role: mygo.RoleAppMenu}
	}
	return &mygo.MenuItem{Label: "Heya", Submenu: []*mygo.MenuItem{
		{Role: mygo.RoleAbout},
		{Label: locales.MenuCheckForUpdates(), Click: func(*mygo.MenuItem, *mygo.Window) { checkForDesktopUpdates() }},
		mygo.Separator(),
		{Role: mygo.RoleServices},
		mygo.Separator(),
		{Role: mygo.RoleHide},
		{Role: mygo.RoleHideOthers},
		{Role: mygo.RoleUnhide},
		mygo.Separator(),
		{Role: mygo.RoleQuit},
	}}
}

var desktopUpdateRunning atomic.Bool

func checkForDesktopUpdates() {
	if runtime.GOOS != "windows" {
		updater.CheckForUpdates()
		return
	}
	if !desktopUpdateRunning.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer desktopUpdateRunning.Store(false)
		home := os.Getenv("LOCALAPPDATA")
		var err error
		if !filepath.IsAbs(home) {
			err = os.ErrNotExist
		} else {
			err = exec.Command(filepath.Join(home, "Heya", "HeyaHost.exe"), "update").Run()
		}
		message := locales.WindowsUpdateChecked()
		if err != nil {
			message = locales.WindowsUpdateCheckFailed()
		}
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{Title: "Heya", Message: message})
	}()
}
