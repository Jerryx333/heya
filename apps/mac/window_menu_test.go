package main

import (
	"testing"

	"github.com/egoist/mygo"
)

// The Window menu has Chrome's keys: ⌘M minimizes, ⌃⌘F is full screen.
func TestWindowMenuHasChromeKeys(t *testing.T) {
	m := mygo.NewMenu([]*mygo.MenuItem{windowMenu()})
	got := map[mygo.MenuRole]string{}
	for _, it := range m.Items()[0].Submenu {
		got[it.Role] = it.Accelerator
	}
	if got[mygo.RoleMinimize] != "CmdOrCtrl+M" || got[mygo.RoleToggleFullScreen] != "Ctrl+Cmd+F" {
		t.Fatalf("window menu keys: %v", got)
	}
}
