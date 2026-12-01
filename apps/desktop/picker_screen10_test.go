package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// 需求屏 10: a New task model row says, under its name, how much it reads at once and the
// Agent · 供应商 it runs on here with how each bills, in Auto's order (past two, how many more); a heya that gives
// no size says 未知 and one without sources keeps the billing words. A paused model says so and 去打开 opens
// Settings → AI.
func TestPickerRowsSayReadsSourcesAndReopen(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	o := handedOnlyOptions()
	million := 1_000_000
	o.Models[0].ContextWindow = &million
	o.Models[0].Sources = []heyaapi.TaskOptionSource{
		{Label: "Claude Code · Claude 订阅", Billing: "subscription"},
		{Label: "Claude Code · Claude 官方 API", Billing: "metered"},
		{Label: "Heya 直连 · 官方额度", Billing: "metered"},
	}
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	tt := h.main(t)
	h.a.newModel = taskModelPick{"anthropic/claude-opus-5-5", "claude-opus-5-5", "high"}
	h.a.seatMenu = true
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "一次能读 约 75 万字 · 先用 Claude Code · Claude 订阅（订阅）、Claude Code · Claude 官方 API（按量计费）、等 1 个")
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "picker-new-task-sources.png"))
	}
	// The search finds a model by the providers under its row, even one past the two shown (评审  屏 10)…
	h.a.browse.query = "官方额度"
	tt.Frame()
	mustLabel(t, tt, "Opus 5.5")
	// …and not by one it does not run on.
	h.a.browse.query = "小浣熊"
	tt.Frame()
	if hasLabel(tt, "Opus 5.5") {
		t.Fatalf("搜不相干的供应商不该列出 Opus：%q", tt.Texts())
	}
	h.a.browse.query = ""
	// No size, no sources (an older heya): 未知, and how it bills.
	o.Models[0].ContextWindow, o.Models[0].Sources = nil, nil
	tt.Frame()
	mustLabel(t, tt, "一次能读多少：未知 · 订阅")

	// Paused: said, and 去打开 goes to Settings → AI.
	mustClick(t, tt, "OpenAI")
	tt.Frame()
	mustLabel(t, tt, "模型已暂停")
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "picker-paused-reopen.png"))
	}
	h.a.settingsTab = tabAppearance
	mustClick(t, tt, "去打开 · GPT-6-Astra")
	h.waitUntil(t, "打开设置 → AI", func(appstate.Snapshot) bool { return h.a.settingsTab == tabAIs })
}
