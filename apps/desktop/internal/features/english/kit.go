package english

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

// narrowWidth is the page width under which the entry and practice rows
// stack their controls (difficulty, shortcut hints, practice buttons).
const narrowWidth = 365

func menuChip(c *ui.Context, col features.Colors, key, label, value string, chevron, disabled bool, initial, current string, picks []Pick) string {
	selected := initial
	menu := ui.SelectBase(c.Key(key), &selected)
	chip := menu.Trigger.Label(label).Value(value).Padding(3, 9).Radius(features.ControlRadius).Disabled(disabled)
	if chip.Hovered() || menu.Open() {
		chip.Background(col.Card2)
	}
	chip.Children(func() {
		ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
			ui.Text(c, value).FontSize(12.5).TextColor(col.Ink2).SingleLine().MaxWidth(220)
			if chevron {
				ui.Text(c, "⌄").FontSize(11).TextColor(col.Ink3)
			}
		})
	})
	menu.Popup(func(panel ui.Element) {
		panel.AttachTo(chip, ui.AnchorBottomEnd, ui.AnchorTopEnd).
			Margin(6, 0, 0, 0).Padding(5).Radius(features.BoxRadius).Background(col.Card).
			Border(1, col.Line).Shadow(0, 8, 24, 0, col.InkStrong.Alpha(0.16)).MinWidth(220).MaxWidth(320)
		ui.Scroll(c).MaxHeight(240).Children(func() {
			ui.Column(c).FillWidth().Children(func() {
				for _, pick := range picks {
					menuItem(c, col, menu.Item(pick.ID), pick.Name, pick.ID == current)
				}
			})
		})
	})
	return selected
}

func menuItem(c *ui.Context, col features.Colors, row ui.Element, label string, chosen bool) {
	row.Label(label).Role(ui.RoleMenuItemRadio).Checked(chosen).FillWidth().Padding(3, 9).Gap(10).Radius(5).AlignItems(ui.Center)
	switch {
	case chosen:
		row.Background(col.Accent.Alpha(0.12))
	case row.Highlighted():
		row.Background(col.Card2)
	}
	row.Children(func() {
		ui.Text(c, label).FontSize(13).TextColor(col.Ink).SingleLine().Grow(1).MinWidth(0)
		if chosen {
			ui.Text(c, "✓").FontSize(12).TextColor(col.Ink2)
		}
	})
}

func pick(c *ui.Context, col features.Colors, key, title string, id *string, picks []Pick) bool {
	before := *id
	value := ""
	for _, pick := range picks {
		if pick.ID == before {
			value = pick.Name
			break
		}
	}
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, title).FontSize(13).TextColor(col.Ink2).Grow(1)
		*id = menuChip(c, col, key, title, value, true, len(picks) == 0, before, before, picks)
	})
	return *id != before
}

func settingsSegment(c *ui.Context, col features.Colors, chosen *int, names []string, narrow bool) bool {
	seg := ui.SegmentedBase(c, chosen, len(names))
	seg.Track.Label(t().CardsDifficulty).Shrink(1).Gap(3).Padding(3).Radius(features.ControlRadius).Background(col.Card2)
	seg.Track.Children(func() {
		for i, name := range names {
			item := seg.Segment(i).Label(name).Padding(4, 6).Radius(5)
			if narrow {
				item.Padding(4, 2).Shrink(1).MinWidth(0)
			}
			ink := col.Ink2
			if i == *chosen {
				item.Background(col.Card).Border(1, col.Line)
				ink = col.InkStrong
			} else if item.Hovered() {
				ink = col.Ink
			}
			item.Children(func() {
				text := ui.Text(c, name).FontSize(12.5).TextColor(ink)
				if narrow {
					text.Wrap()
				} else {
					text.SingleLine()
				}
			})
		}
	})
	return seg.Track.Changed()
}

func keycap(c *ui.Context, col features.Colors, key string, primary bool) {
	ink, line := col.Ink2, col.ButtonLine
	if primary {
		ink, line = col.OnAccent, col.OnAccent.Alpha(0.65)
	}
	ui.Text(c, key).FontSize(10.5).TextColor(ink).Padding(1, 4).Radius(3).Border(1, line).SingleLine()
}

func actionButton(c *ui.Context, col features.Colors, key, label string, primary, compact bool, icon *ui.SVG, shortcut string) ui.Element {
	b, ink := buttonSurface(c, col, key, label, primary)
	if compact {
		b.Padding(3, 9)
	} else {
		b.Padding(6, 14)
	}
	if shortcut != "" {
		b.Tooltip(label + "  " + shortcut)
	}
	b.Children(func() {
		ui.Row(c).Grow(1).Gap(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if icon != nil {
				ui.Icon(c, icon).FontSize(14).TextColor(ink)
			}
			ui.Text(c, label).FontSize(13.5).FontWeight(600).TextColor(ink).SingleLine()
			if shortcut != "" {
				keycap(c, col, shortcut, primary)
			}
		})
	})
	return b
}

func buttonSurface(c *ui.Context, col features.Colors, key, label string, primary bool) (ui.Element, ui.Color) {
	b := ui.ButtonBase(c.Key(key)).Radius(features.ControlRadius).Label(label)
	ink := col.InkStrong
	if primary {
		b.Background(col.Accent)
		ink = col.OnAccent
	} else {
		b.Background(col.Card).Border(1, col.ButtonLine)
		if b.Hovered() {
			b.Background(col.Card2)
		}
	}
	return b, ink
}

func practiceButton(c *ui.Context, col features.Colors, key, label string, primary, narrow bool, icon *ui.SVG, shortcut string) ui.Element {
	if !narrow {
		return actionButton(c, col, key, label, primary, true, icon, shortcut)
	}
	b, ink := buttonSurface(c, col, key, label, primary)
	b.Grow(1).Basis(0).MinWidth(0).FillHeight().Padding(2, 2).Tooltip(label + "  " + shortcut)
	b.Children(func() {
		ui.Column(c).Fill().Gap(1).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, label).FontSize(11.5).FontWeight(600).TextColor(ink).SingleLine().FillWidth().TextAlign(ui.Center)
			ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
				ui.Icon(c, icon).FontSize(12).TextColor(ink)
				keycap(c, col, shortcut, primary)
			})
		})
	})
	return b
}

func wide(c *ui.Context, col features.Colors, key, label string, primary bool) ui.Element {
	return actionButton(c, col, key, label, primary, false, nil, "").FillWidth().Height(38)
}

func small(c *ui.Context, col features.Colors, key, label string) ui.Element {
	return actionButton(c, col, key, label, false, true, nil, "")
}

func textLink(c *ui.Context, col features.Colors, key, label string) ui.Element {
	b := ui.ButtonBase(c.Key(key)).Role(ui.RoleLink).Label(label).Padding(2, 4).Radius(features.ControlRadius)
	ink := col.Ink2
	if b.Hovered() {
		ink = col.Accent
	}
	b.Children(func() { ui.Text(c, label).FontSize(12.5).TextColor(ink) })
	return b
}

func iconButton(c *ui.Context, col features.Colors, key string, icon *ui.SVG, label string) ui.Element {
	b := ui.ButtonBase(c.Key(key)).Size(30, 30).Radius(features.ControlRadius).Tooltip(label).Label(label).Shrink(0)
	if b.Hovered() {
		b.Background(col.Card2)
	}
	b.Children(func() {
		ui.Row(c).Fill().AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Icon(c, icon).FontSize(16).TextColor(col.Ink2)
		})
	})
	return b
}
