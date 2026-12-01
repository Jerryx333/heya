package toolkit

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Local is 工具箱: the local tools in the review's toolkit check,
// one row each, with 更新 for what is behind. The data is the same appstate
// the review page reads; it is read again when this page opens.
func (a *Page) Local(c *ui.Context, r appstate.ReviewView, showEvery bool) {
	p := kit.Colors(c.Theme().Dark)
	// Every computer's tools are the toolkit page's, once a row of the Review group ( 第 1 批).
	var every func()
	if showEvery {
		every = func() {
			if kit.AccentTextButton(c, locales.SettingsToolboxEvery()).Clicked() {
				a.host.OpenAll()
			}
		}
	}
	kit.SettingsSection(c, locales.SettingsToolbox(), locales.SettingsToolboxNote(), every, func() {
		if r.ToolkitErr != "" {
			ui.Column(c).Padding(10, 14).FillWidth().Children(func() {
				kit.ErrorRow(c, r.ToolkitErr)
			})
			return
		}
		if !r.ToolkitReady || r.Toolkit.CheckedAt == 0 {
			ui.Column(c).Padding(10, 14).FillWidth().Children(func() {
				ui.Text(c, locales.ToolkitNotChecked()).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			return
		}
		t := r.Toolkit
		for i, tool := range toolkitRows(t) {
			if i > 0 {
				kit.NavRule(c)
			}
			a.toolboxRow(c, t, tool)
		}
	})
}

// toolboxRow is one tool: its version and state on this Mac, and 更新 when
// it is behind; the same ask the review page starts.
func (a *Page) toolboxRow(c *ui.Context, t heyaapi.Toolkit, tool heyaapi.ToolkitTool) {
	p := kit.Colors(c.Theme().Dark)
	cell, ok := toolkitCellFor(t, tool)
	view := toolkitCell(cell, ok)
	state, word := "ok", locales.ToolkitCurrent()
	if !ok {
		state, word = "unknown", locales.ToolkitNotChecked()
	} else {
		switch {
		case view.Behind():
			state, word = "warn", locales.SkillsUpdateTag()
			if view.ForkBehind && cell.State != "behind" {
				word = view.Sub
			}
		case cell.State == "manual":
			state, word = "unknown", locales.ToolkitManual()
		case cell.State == "failed":
			state, word = "missing", locales.ToolkitFailed()
		case cell.State == "pinned":
			state, word = "warn", locales.ToolkitPinned()
		}
	}
	version := view.Text
	if version == "—" {
		version = "?"
	}
	line := version + " · " + word
	ui.Row(c).Padding(10, 14).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		mark, color := "✓", p.Online
		switch state {
		case "warn":
			mark, color = "!", p.Amber
		case "missing":
			mark, color = "×", p.Danger
		case "unknown":
			mark, color = "–", p.Ink3
		}
		ui.Text(c, mark).FontSize(kit.FontBody).Bold().TextColor(color).Shrink(0).Width(checkupMarkWidth).TextAlign(ui.Center)
		ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, tool.Name).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
			ui.Text(c, line).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
		})
		if view.Behind() {
			if kit.OutlineButton(c, locales.SettingsToolUpdate()).Disabled(a.toolkitAsk.asking).Clicked() {
				a.askUpgrade(t)
			}
		}
	})
}

// toolkitCellFor picks this check's cell for a tool: the first Mac that has
// it, as the settings page speaks of this Mac's tools.
func toolkitCellFor(t heyaapi.Toolkit, tool heyaapi.ToolkitTool) (heyaapi.ToolkitCell, bool) {
	for _, m := range t.Machines {
		if cell, ok := tool.Cells[m.Name]; ok {
			return cell, true
		}
	}
	return heyaapi.ToolkitCell{}, false
}

const checkupMarkWidth = 14
