package toolkit

import (
	"heya/apps/desktop/locales"
	"sort"
	"time"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The Toolkit page (docs/design.md「Heya 的全家桶页」,): the
// owner's tool family on each Mac, one row per tool with the Macs side by
// side, under GitHub in the Review group. heya checks once a day and never
// upgrades on its own; 「让 Heya 升级」 starts a task that does.
// CheckedTime is a check's time on this Mac's clock.
func CheckedTime(ms int64) string {
	return i18n.FormatDate(i18n.Locale(), time.UnixMilli(ms).Local(), i18n.DateOptions{Skeleton: "MMMdHm"})
}

// toolkitMachineLine says a Mac whose last try failed, and how old what is
// shown for it is; "" when it answered.
func toolkitMachineLine(m heyaapi.ToolkitMachine) string {
	if m.Error == "" {
		return ""
	}
	tried, checked := "", ""
	if m.TriedAt > 0 {
		tried = CheckedTime(m.TriedAt)
	}
	if m.CheckedAt > 0 {
		checked = CheckedTime(m.CheckedAt)
	}
	reason := m.Error
	if reason == "no-use" {
		reason = "noUse"
	}
	triedState, checkedState := "some", "some"
	if tried == "" {
		triedState = "none"
	}
	if checked == "" {
		checkedState = "none"
	}
	return locales.ToolkitMachine(m.Name, reason, triedState, tried, checkedState, checked)
}

// toolkitView is one cell as shown: its text, a label after it, the line
// under it (a fork behind upstream), and which of them has something newer.
type toolkitView struct {
	Text, Tag, Sub, Tip string
	Newer, ForkBehind   bool
}

// Behind is whether the tool or its fork has something newer.
func (v toolkitView) Behind() bool { return v.Newer || v.ForkBehind }

func toolkitCell(cell heyaapi.ToolkitCell, ok bool) toolkitView {
	if !ok {
		return toolkitView{Text: "—"}
	}
	version := cell.Version
	if version == "" {
		version = "?"
	}
	v := toolkitView{Text: version, Tip: cell.Note}
	switch cell.State {
	case "behind":
		latest := cell.Latest
		if latest == "" {
			latest = locales.ToolkitNewer()
		}
		v.Text, v.Newer = version+" → "+latest, true
	case "pinned":
		v.Tag, v.Tip = locales.ToolkitPinned(), cell.Pinned
	case "manual":
		v.Tag = locales.ToolkitManual()
	case "failed":
		v.Tag = locales.ToolkitFailed()
	}
	if f := cell.Fork; f != nil && f.State == "behind" {
		v.Sub, v.ForkBehind = locales.ToolkitFork(f.Behind), true
	}
	return v
}

// toolkitRows are the tools, those with something newer first.
func toolkitRows(t heyaapi.Toolkit) []heyaapi.ToolkitTool {
	rows := append([]heyaapi.ToolkitTool{}, t.Tools...)
	behind := func(tool heyaapi.ToolkitTool) bool {
		for _, cell := range tool.Cells {
			if toolkitCell(cell, true).Behind() {
				return true
			}
		}
		return false
	}
	sort.SliceStable(rows, func(i, j int) bool { return behind(rows[i]) && !behind(rows[j]) })
	return rows
}

func toolkitSummary(t heyaapi.Toolkit) string {
	if t.Upgrades() == 0 {
		return locales.ToolkitCurrent()
	}
	return locales.ToolkitUpgrades(t.Upgrades())
}

func (a *Page) View(c *ui.Context, r appstate.ReviewView) {
	p := kit.Colors(c.Theme().Dark)
	t := r.Toolkit
	ui.Column(c).Fill().Padding(24, 24, 0, 24).Gap(14).Children(func() {
		note := locales.ToolkitVersions()
		if t.CheckedAt > 0 {
			note = locales.ToolkitChecked(CheckedTime(t.CheckedAt))
		}
		a.host.Title(c, locales.ToolkitTitle(), note)
		if r.ToolkitErr != "" {
			kit.ErrorRow(c, r.ToolkitErr)
		}
		if r.ToolkitReady && t.CheckedAt == 0 {
			ui.Text(c, locales.ToolkitNotChecked()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		if t.CheckedAt == 0 {
			return
		}
		for _, m := range t.Machines {
			if line := toolkitMachineLine(m); line != "" {
				ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Amber)
			}
		}
		ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Center).Children(func() {
			summary := ui.Text(c, toolkitSummary(t)).FontSize(kit.FontBody).Bold()
			if t.Upgrades() == 0 {
				summary.TextColor(p.Ink2)
				return
			}
			summary.TextColor(p.Amber)
			n := len(toolkitUpgradeItems(t))
			switch {
			case n == 0:
			case a.toolkitAsk.started(t) != 0:
				if kit.OutlineButton(c, locales.ToolkitAskOpen()).Clicked() {
					a.askUpgrade(t)
				}
			case kit.PrimaryButton(c, locales.ToolkitAsk()).Label(locales.ToolkitAskLabel(n)).Disabled(a.toolkitAsk.asking).Clicked():
				a.askUpgrade(t)
			}
		})
		if a.toolkitAsk.failed && t.Upgrades() > 0 && a.toolkitAsk.started(t) == 0 {
			kit.ErrorRow(c, locales.ToolkitAskFailed())
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			ui.Column(c).FillWidth().Gap(10).Padding(2, 0, 24, 0).Children(func() {
				toolkitTable(c, t)
				ui.Text(c, locales.ToolkitNote()).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
		})
	})
}

// toolkitTable is a header with the Macs, then a row per tool.
func toolkitTable(c *ui.Context, t heyaapi.Toolkit) {
	p := kit.Colors(c.Theme().Dark)
	kit.NavGroup(c, func() {
		ui.Row(c).FillWidth().Gap(12).Padding(10, 14).Children(func() {
			ui.Text(c, locales.ToolkitTool()).FontSize(kit.FontCaption).TextColor(p.Ink3).Grow(1).Basis(0)
			for _, m := range t.Machines {
				ui.Text(c, m.Name).FontSize(kit.FontCaption).TextColor(p.Ink3).Grow(1).Basis(0)
			}
		})
		for _, tool := range toolkitRows(t) {
			kit.NavRule(c)
			ui.Row(c).FillWidth().Gap(12).Padding(9, 14).AlignItems(ui.Center).Children(func() {
				ui.Text(c, tool.Name).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1).Basis(0).SingleLine()
				for _, m := range t.Machines {
					cell, ok := tool.Cells[m.Name]
					toolkitCellView(c, toolkitCell(cell, ok))
				}
			})
		}
	})
}

func toolkitCellView(c *ui.Context, v toolkitView) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Grow(1).Basis(0).Gap(2).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			text := ui.Text(c, v.Text).FontSize(kit.FontBody).SingleLine().Selectable()
			switch {
			case v.Newer:
				text.TextColor(p.Amber)
			case v.Text == "—":
				text.TextColor(p.Ink3)
			default:
				text.TextColor(p.Ink)
			}
			if v.Tag != "" {
				label := kit.TagText(c, v.Tag, p.Ink2, ui.Color{}, p.Line)
				if v.Tip != "" {
					label.Tooltip(v.Tip)
				}
			} else if v.Tip != "" {
				text.Tooltip(v.Tip)
			}
		})
		if v.Sub != "" {
			ui.Text(c, v.Sub).FontSize(kit.FontCaption).TextColor(p.Amber)
		}
	})
}
