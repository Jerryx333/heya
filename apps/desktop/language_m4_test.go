package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
	"testing"
)

func TestNewTaskPageEnglishM4(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := ui.NewTester(func(c *ui.Context) { h.a.newTaskPane(c, h.a.state.Snapshot()) }, 1000, 800)
	tt.Frame()
	mustLabel(t, tt, "新任务")
	showLanguage(t, tt, "en")
	for _, label := range []string{"New task", "Tidy a folder", "Check this Mac", "Research something"} {
		mustLabel(t, tt, label)
	}
	for _, label := range []string{"新任务", "整理一个文件夹", "给这台 Mac 做个体检", "查清楚一件事"} {
		if tt.HasText(label) {
			t.Fatalf("Chinese remained after language change: %q", label)
		}
	}
	// Resolve templates again after changing language, rather than caching Chinese.
	for _, s := range starters() {
		if s.title == "Check this Mac" && !strings.Contains(s.prompt, "plain-English") {
			t.Fatal(s.prompt)
		}
	}
}

func TestTeamPageEnglishM4(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	view := appstate.TeamView{Policy: &heyaapi.Team{Guards: map[string]bool{"cross-vendor-review": true}}}
	tt := ui.NewTester(func(c *ui.Context) { h.a.ruleSwitches(c, view, false) }, 800, 500)
	tt.Frame()
	mustLabel(t, tt, "通用规则")
	showLanguage(t, tt, "en")
	for _, label := range []string{"General rules", "Review by another provider", "Hands-off lead"} {
		mustLabel(t, tt, label)
	}
	for _, label := range []string{"通用规则", "换一家公司检查", "主导不动手"} {
		if tt.HasText(label) {
			t.Fatalf("Chinese remained: %q", label)
		}
	}
}
