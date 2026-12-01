package main

import (
	"testing"

	"github.com/egoist/mygo"
)

// The owner's build keeps the system's app menu; Heya for friends, which
// updates itself, has "Check for Updates…" after About.
func TestAppMenuChecksForUpdatesOnlyInABuildThatUpdates(t *testing.T) {
	if item := appMenuItem(false); item.Role != mygo.RoleAppMenu || item.Submenu != nil {
		t.Fatalf("没有更新的构建换了应用菜单：%+v", item)
	}
	item := appMenuItem(true)
	if len(item.Submenu) < 3 || item.Submenu[0].Role != mygo.RoleAbout {
		t.Fatalf("应用菜单第一项不是关于：%+v", item.Submenu)
	}
	if check := item.Submenu[1]; check.Label != "检查更新…" || check.Click == nil {
		t.Fatalf("关于后面不是检查更新：%+v", check)
	}
	if last := item.Submenu[len(item.Submenu)-1]; last.Role != mygo.RoleQuit {
		t.Fatalf("应用菜单最后一项不是退出：%+v", last)
	}
}
