package main

import (
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// TestMeteredModelNameNotClipped (工作单 228 v4): marking a model 按量 in the switch menu must not clip its
// name: 「DeepSeek V4.1 Flash（Mistral）」 is told from the other DeepSeek V4.1 Flash only by the part in brackets.
func TestMeteredModelNameNotClipped(t *testing.T) {
	str := func(value string) *string { return &value }
	const name = "DeepSeek V4.1 Flash（Mistral）"
	natural := ui.NewTester(func(c *ui.Context) {
		ui.Row(c).Children(func() { ui.Text(c, name).FontSize(13).SingleLine() })
	}, 900, 200)
	natural.Frame()
	full, ok := natural.Find(name)
	if !ok {
		t.Fatal("量不出名字原本多宽")
	}

	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	medium := "medium"
	opus := heyaapi.Selection{Model: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Effort: &medium}
	options := heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: str("anthropic"), Efforts: []*string{str("medium")}},
			{Choice: "deepseek/deepseek-v4-1-flash", Selection: heyaapi.ModelRef{NS: "deepseek", ID: "deepseek-v4-1-flash"}, Label: "DeepSeek V4.1 Flash", Maker: str("deepseek"), Efforts: []*string{str("low")}},
			{Choice: "mistral/deepseek-v4-1-flash", Selection: heyaapi.ModelRef{NS: "mistral", ID: "deepseek-v4-1-flash"}, Label: name, Maker: str("deepseek"), Efforts: []*string{str("low")}},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "B", Name: "Studio"}},
		Cells: []heyaapi.TaskCell{
			{Choice: "anthropic/claude-opus-5-5", Effort: str("medium"), Computer: "B", State: "ready"},
			{Choice: "deepseek/deepseek-v4-1-flash", Effort: str("low"), Computer: "B", State: "ready"},
			{Choice: "mistral/deepseek-v4-1-flash", Effort: str("low"), Computer: "B", State: "metered-consent"},
		},
	}
	h.a.taskSelection = taskSelectionTable{options: &options, at: h.a.now()}
	task := heyaapi.Task{ID: 21, Status: "idle", Machine: "peer:B", Selection: &opus}
	h.a.taskModelMenu = true
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskModelChip(c, task, nil, h.a.state.Snapshot()) }, 900, 600)
	tt.Frame()
	mustClick(t, tt, "DeepSeek")
	tt.Frame()
	mustLabel(t, tt, "按量")
	shown, ok := tt.Find(name)
	if !ok {
		t.Fatalf("菜单里没有「%s」：%q", name, tt.Texts())
	}
	if shown.W+0.5 < full.W {
		t.Fatalf("「%s」被截了：菜单里宽 %.1f，完整要 %.1f", name, shown.W, full.W)
	}
}
