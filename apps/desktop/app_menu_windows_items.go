package main

import (
	"github.com/egoist/mygo"
	"heya/apps/desktop/locales"
)

func windowsMenus(settings *mygo.MenuItem) (app, edit, window *mygo.MenuItem) {
	app = &mygo.MenuItem{Label: "Heya", Submenu: []*mygo.MenuItem{
		{Label: locales.WindowsMenuAbout(), Click: func(*mygo.MenuItem, *mygo.Window) {
			_, _ = mygo.Dialog.Message(mygo.MessageOptions{Title: locales.WindowsMenuAbout(), Message: "Heya " + appVersion})
		}},
		{Label: locales.MenuCheckForUpdates(), Click: func(*mygo.MenuItem, *mygo.Window) { checkForDesktopUpdates() }},
		settings,
		mygo.Separator(), {Role: mygo.RoleQuit},
	}}
	edit = &mygo.MenuItem{Label: locales.WindowsMenuEdit(), Submenu: []*mygo.MenuItem{
		{Role: mygo.RoleUndo}, {Role: mygo.RoleRedo}, mygo.Separator(),
		{Role: mygo.RoleCut}, {Role: mygo.RoleCopy}, {Role: mygo.RolePaste},
		mygo.Separator(), {Role: mygo.RoleSelectAll},
	}}
	window = &mygo.MenuItem{Label: locales.WindowsMenuWindow(), Submenu: []*mygo.MenuItem{
		{Role: mygo.RoleMinimize},
		{Role: mygo.RoleZoom, Label: locales.WindowsMenuMaximizeRestore()},
		{Role: mygo.RoleToggleFullScreen},
	}}
	return app, edit, window
}
