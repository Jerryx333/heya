package kit

import (
	"github.com/egoist/mygo/ui"
)

// AgentMenuItem is one action in a card's ⋯ menu, labeled for the account or
// model it acts on. A disabled one says the same words, greyed; the menu's
// other rows keep the action reachable where it applies.
func AgentMenuItem(c *ui.Context, text, label string, disabled bool) bool {
	return AgentMenuItemTip(c, text, label, "", disabled)
}

// AgentMenuItemTip is AgentMenuItem with a hover note saying what the action
// does (用作聊天 / 新建任务 kept the seats page's notes).
func AgentMenuItemTip(c *ui.Context, text, label, tip string, disabled bool) bool {
	return AgentMenuItemInk(c, text, label, tip, Colors(c.Theme().Dark).Ink, disabled)
}

// AgentMenuItemInk is AgentMenuItemTip in a color of its own: red for an
// action that cannot be undone, last in its menu.
func AgentMenuItemInk(c *ui.Context, text, label, tip string, ink ui.Color, disabled bool) bool {
	p := Colors(c.Theme().Dark)
	row := InsetRing(ui.ButtonBase(c).Label(label).FillWidth().Padding(3, 9).Radius(5).Disabled(disabled), 4)
	if tip != "" {
		row.Tooltip(tip)
	}
	switch {
	case disabled:
		row.Children(func() {
			ui.Row(c).Grow(1).Children(func() { ui.Text(c, text).FontSize(FontBody).TextColor(p.Ink3).SingleLine() })
		})
		return false
	case row.Hovered():
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Row(c).Grow(1).Children(func() { ui.Text(c, text).FontSize(FontBody).TextColor(ink).SingleLine() })
	})
	return row.Clicked()
}

func FoldChevron(open bool) string {
	if open {
		return "⌄"
	}
	return "›"
}

// NavGroup is a white rounded group of rows, hairlines between them.
func NavGroup(c *ui.Context, rows func()) {
	p := Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Radius(RadiusBox).Background(p.Card).Border(1, p.Line).Clip().Children(rows)
}

func NavRule(c *ui.Context) {
	ui.Box(c).Height(1).FillWidth().Background(Colors(c.Theme().Dark).Line)
}

// SettingsSection is a titled card: the title (and a quiet note or an action
// at its right) over a group of rows.
func SettingsSection(c *ui.Context, title, note string, end func(), body func()) {
	p := Colors(c.Theme().Dark)
	ui.Column(c).Gap(8).FillWidth().Children(func() {
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Text(c, title).FontSize(FontBody).Bold().TextColor(p.InkStrong).Shrink(0)
			if note != "" {
				ui.Text(c, note).FontSize(FontCaption).TextColor(p.Ink2).Grow(1).Shrink(1).SingleLine()
			} else {
				ui.Spacer(c)
			}
			if end != nil {
				end()
			}
		})
		NavGroup(c, body)
	})
}

// SettingsMenuAction is a normal item of a row's ⋯ menu.
func SettingsMenuAction(c *ui.Context, text, label string) bool {
	return AgentMenuItem(c, text, label, false)
}

// SettingsMenuDanger is the last item of a row's ⋯ menu: red, under a
// hairline, for the action that cannot be undone.
func SettingsMenuDanger(c *ui.Context, text, label string) bool {
	p := Colors(c.Theme().Dark)
	ui.Box(c).Height(1).Margin(4, 8).Background(p.Line).Shrink(0)
	row := InsetRing(ui.ButtonBase(c).Label(label).FillWidth().Padding(3, 9).Radius(5), 4)
	if row.Hovered() {
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Row(c).Grow(1).Children(func() { ui.Text(c, text).FontSize(FontBody).TextColor(p.Danger).SingleLine() })
	})
	return row.Clicked()
}

// SettingsSegment is a two-choice segmented control, as the skills page's
// 在用/精选 and the appearance page's mode.
func SettingsSegment(c *ui.Context, choices []string, chosen int, pick func(int)) {
	p := Colors(c.Theme().Dark)
	ui.Row(c).Gap(3).Padding(3).Radius(RadiusControl).Background(p.Card2).Shrink(0).Children(func() {
		for i, name := range choices {
			on := i == chosen
			item := ui.ButtonBase(c).Label(name).Padding(4, 12).Radius(5)
			color := p.Ink2
			switch {
			case on:
				item.Background(p.Card).Border(1, p.Line)
				color = p.InkStrong
			case item.Hovered():
				color = p.Ink
			}
			item.Children(func() { ui.Text(c, name).FontSize(FontBody).TextColor(color) })
			if item.Clicked() && !on {
				pick(i)
			}
		}
	})
}

func TeamText(c *ui.Context, text string) {
	ui.Text(c, text).FontSize(FontBody).TextColor(Colors(c.Theme().Dark).Ink2).LineHeight(1.4).Pretty()
}
