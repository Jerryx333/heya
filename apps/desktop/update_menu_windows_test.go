package main

import (
	"strings"
	"testing"

	"github.com/egoist/mygo"

	"heya/apps/desktop/locales"
)

func TestWindowsMenuTreeHasLabelsAndCleanSeparators(t *testing.T) {
	for _, updates := range []bool{false, true} {
		items := (&App{}).appMenu(updates).Items()
		var check func([]*mygo.MenuItem)
		check = func(items []*mygo.MenuItem) {
			for i, item := range items {
				if item.Type == mygo.MenuItemSeparator {
					if i == 0 || i == len(items)-1 || items[i-1].Type == mygo.MenuItemSeparator {
						t.Fatalf("分隔线位置不对：%d", i)
					}
				} else if strings.TrimSpace(item.Label) == "" || item.Hidden {
					t.Fatalf("菜单项没有标签或被系统隐藏：%+v", item)
				}
				check(item.Submenu)
			}
		}
		check(items)
		for _, item := range items[2].Submenu {
			if item.Type != mygo.MenuItemSeparator && !strings.Contains(item.Accelerator, "Ctrl+") {
				t.Fatalf("编辑项缺少 Ctrl 快捷键：%+v", item)
			}
		}
	}
}

func TestWindowsMenuChecksForUpdatesWithMacUpdaterDisabled(t *testing.T) {
	items := (&App{}).appMenu(false).Items()[0].Submenu
	if len(items) < 2 || items[1].Label != locales.MenuCheckForUpdates() || items[1].Click == nil || items[1].Disabled {
		t.Fatalf("关于菜单下缺少可用的检查更新项：%+v", items)
	}
}
