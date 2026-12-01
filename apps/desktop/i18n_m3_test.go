package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestOutputsPageEnglish(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	tt := ui.NewTester(h.a.outputsPaneForLanguageTest, 900, 650)
	showLanguage(t, tt, "en")
	for _, text := range []string{"No files yet: when a task makes a document, a table or a folder for you, it shows up here.", "Show all", "Open the task", "Task #7"} {
		mustLabel(t, tt, text)
	}
	for _, text := range []string{"还没有文件：任务为你做出文档、表格或文件夹后，会显示在这里。", "显示全部", "打开任务", "任务 #7"} {
		if tt.HasText(text) {
			t.Fatalf("Chinese in English outputs: %q", text)
		}
	}
	// An error already recorded changes language with the page.
	h.a.outputsErr = deferredText("outputsOpenFailed", map[string]any{"name": "test error"})
	tt.Frame()
	mustLabel(t, tt, "Could not open it")
	mustLabel(t, tt, "test error")
	showLanguage(t, tt, "zh-Hans")
	mustLabel(t, tt, "打不开")
}

func (a *App) outputsPaneForLanguageTest(c *ui.Context) {
	a.files.FilterTask(7)
	a.outputsPane(c, appstate.ReviewView{OutputsReady: true})
}

func TestResearchPageEnglish(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	tt := ui.NewTester(func(c *ui.Context) {
		h.a.research.View(c, appstate.ReviewView{ResearchReady: true}, nil, pageSide)
	}, 900, 650)
	showLanguage(t, tt, "en")
	for _, text := range []string{"New research", "No reports yet", "0 reports · 0 published"} {
		mustLabel(t, tt, text)
	}
	for _, text := range []string{"调研", "新调研", "还没有报告"} {
		if tt.HasText(text) {
			t.Fatalf("Chinese in English research: %q", text)
		}
	}
	h.a.research.SetNote(h.a.research.TakedownNote(deferredText("researchDeleted", nil), heyaapi.ResearchTakedown{Deployed: true, Site: "unknown"}))
	tt.Frame()
	mustLabel(t, tt, "Deleted; whether Cloudflare still has the old page could not be checked")
	showLanguage(t, tt, "zh-Hans")
	mustLabel(t, tt, "已删除；没能确认 Cloudflare 是否还缓存着旧页面")
}
