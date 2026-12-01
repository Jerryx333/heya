package main

import (
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The one model picker ( 第 2 批, 统一设计 AI 设置屏 10): a search on top,
// the models used last and the starred ones, 全部 and the groups on the left
// (makers; a task's Agent · provider), the models by group on the right, each with its mark, why it
// is off and a star; under them the chosen model's 思考深度 and, when more
// than one account offers it, the accounts; 管理模型… opens Settings → AI.
// What it picks and how (stage, tierNote, accounts) is pickSteps' as before
//; only the look and the finding changed. Where the list comes from is
// 's.

const (
	pickerWidth    = 600
	pickerMakerW   = 132
	pickerListH    = 220
	pickerQuickMax = 3 // recent ones shown
	pickerStarsMax = 4 // starred ones shown
)

// pickSteps draws the picker. The name stays: five menus call it.
func pickSteps(c *ui.Context, browse *pickerBrowse, menu pickMenu) {
	p := kit.Colors(c.Theme().Dark)
	makers := pickRows(menu.choices)
	// It opens on the maker and model in use; 全部 is one click up.
	current, currentKey := "", ""
	for _, m := range makers {
		for _, row := range m.models {
			if row.has(menu.at) {
				current, currentKey = m.maker, pickerID(row)
			}
		}
	}
	if !browse.open {
		*browse = pickerBrowse{open: true, maker: current, model: currentKey}
	}
	accounts := append([]string{menu.at.account}, menu.prefer...)
	say := menu.tier
	if say == nil {
		say = effortLabel
	}
	pick := func(row pickModelRow, at pickAt, done bool) {
		menu.prefs.used(prefID(row))
		menu.pick(at, done)
	}
	// A model stays on the account in use (a tier it lacks goes to its own
	// default); a tier may move it to an account that takes it.
	pickRow := func(row pickModelRow, tier string, byTier, done bool) {
		choice := row.choice(tier, byTier, accounts)
		pick(row, pickAt{choice.account, choice.model, choice.tierFor(tier)}, done)
	}
	// Choosing a model: shown below with its tiers; picked at once unless the
	// settings wait for a tier (stage) and it has more than one.
	choose := func(row pickModelRow) {
		browse.model = pickerID(row)
		tiers := row.menuTiers(menu.at.account, menu.tierRank)
		if !menu.stage || len(tiers) < 2 {
			pickRow(row, menu.at.tier, false, len(tiers) == 0 || menu.stage)
		}
	}
	findBy := func(id func(pickModelRow) string) func(string) (pickModelRow, bool) {
		return func(key string) (pickModelRow, bool) {
			for _, m := range makers {
				for _, row := range m.models {
					if id(row) == key {
						return row, true
					}
				}
			}
			return pickModelRow{}, false
		}
	}
	find := findBy(pickerID)
	query := strings.ToLower(strings.TrimSpace(browse.query))
	ui.Column(c).Width(pickerWidth).Gap(6).Padding(4).Children(func() {
		kit.FieldInput(c, &browse.query, locales.ModelPickerFind()).FillWidth().Label(locales.ModelPickerFind())
		pickerQuick(c, menu.prefs, findBy(prefID), choose)
		ui.Box(c).Height(1).FillWidth().Background(p.Line)
		ui.Row(c).Gap(6).AlignItems(ui.Stretch).FillWidth().Children(func() {
			ui.Column(c).Width(pickerMakerW).Shrink(0).Children(func() {
				if menuItem(c, locales.ModelPickerAll(), "", false, browse.maker == "" && query == "") {
					browse.maker, browse.query = "", ""
				}
				for _, m := range makers {
					// A maker off only for the computer picked stays open, its models saying why.
					if m.off() && shortOff(m.offNote()) {
						menuItemOff(c, m.label, m.offNote())
					} else if menuItem(c, m.label, "", false, browse.maker == m.maker && query == "") && (browse.maker != m.maker || query != "") {
						// A model not of this maker goes from below, so its tiers cannot pick it: after another
						// maker, or one chosen across makers while searching.
						if row, ok := find(browse.model); !ok || pickerSection(row) != m.maker {
							browse.model = ""
						}
						browse.maker, browse.query = m.maker, ""
					}
				}
			})
			ui.Box(c).Width(1).Background(p.Line)
			listH := float32(pickerListH)
			if menu.listH > 0 {
				listH = menu.listH
			}
			ui.Scroll(c).Grow(1).MaxHeight(listH).Children(func() {
				ui.Column(c).FillWidth().Children(func() {
					shown := 0
					for _, m := range makers {
						if query == "" && browse.maker != "" && m.maker != browse.maker {
							continue
						}
						var rows []pickModelRow
						for _, row := range m.models {
							if query == "" || pickerMatches(row, m, query) {
								rows = append(rows, row)
							}
						}
						if len(rows) == 0 {
							continue
						}
						if browse.maker == "" || query != "" {
							menuHeading(c, m.label)
						}
						for _, row := range rows {
							shown++
							pickerModelLine(c, menu, pickerID(row), row, pickerID(row) == browse.model, choose)
						}
					}
					if shown == 0 {
						ui.Text(c, locales.ModelPickerNone(strings.TrimSpace(browse.query))).FontSize(kit.FontBody).TextColor(p.Ink3).Padding(8, 9)
					}
				})
			})
		})
		if row, ok := find(browse.model); ok && !row.off() {
			pickerTiers(c, menu, row, accounts, say, pickRow, pick)
		}
		if menu.manage != nil {
			ui.Box(c).Height(1).FillWidth().Background(p.Line)
			if menuItem(c, locales.ModelPickerManage(), "", false, false) {
				menu.manage()
			}
		}
	})
}

// pickerSection is the group a model row is listed under.
func pickerSection(row pickModelRow) string {
	section, _ := row.choices[0].sectionOf()
	return section
}

// pickerID is a model row's name in the picker: its group (section or
// maker) and its key, so two groups' models said alike stay apart.
func pickerID(row pickModelRow) string {
	section, _ := row.choices[0].sectionOf() // pickRows puts a row under its choices' section
	return section + "/" + row.key
}

// prefID is how 最近用过 and 收藏 know a model in every menu: its maker and
// its key, whatever group a menu lists it under.
func prefID(row pickModelRow) string {
	return row.choices[0].maker + "/" + row.key
}

// pickerMatches: the words found in the model's name, its maker, an account's name or the line under the row
// (New task's Agent · 供应商, 评审  屏 10: 「官方额度」 finds the models that run there).
func pickerMatches(row pickModelRow, m pickMakerRow, query string) bool {
	if strings.Contains(strings.ToLower(row.name), query) || strings.Contains(strings.ToLower(m.label), query) {
		return true
	}
	for _, choice := range row.choices {
		if strings.Contains(strings.ToLower(choice.accountLabel), query) || strings.Contains(strings.ToLower(choice.via), query) ||
			strings.Contains(strings.ToLower(choice.sources), query) {
			return true
		}
	}
	return false
}

// pickerQuick is the line of the models used last and the starred ones, each
// one click away; models no longer offered, or off, are left out.
func pickerQuick(c *ui.Context, prefs *modelPrefs, find func(string) (pickModelRow, bool), choose func(pickModelRow)) {
	if prefs == nil {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	take := func(keys []string, most int) []pickModelRow {
		var rows []pickModelRow
		for _, key := range keys {
			if row, ok := find(key); ok && !row.off() && len(rows) < most {
				rows = append(rows, row)
			}
		}
		return rows
	}
	recent, starred := take(prefs.recent(), pickerQuickMax), take(prefs.starred(), pickerStarsMax)
	if len(recent) == 0 && len(starred) == 0 {
		return
	}
	ui.Row(c).Gap(6).AlignItems(ui.Center).Wrap().Padding(0, 4).Children(func() {
		group := func(title string, rows []pickModelRow, star bool) {
			if len(rows) == 0 {
				return
			}
			ui.Text(c, title).FontSize(kit.FontCaption).TextColor(p.Ink3)
			for _, row := range rows {
				chip := ui.ButtonBase(c).Padding(2, 8).Radius(kit.RadiusControl).Label(title + " · " + row.name)
				if chip.Hovered() {
					chip.Background(p.Hover)
				}
				chip.Children(func() {
					ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
						if star {
							ui.Icon(c, kit.IconStar).FontSize(11).TextColor(p.Ink3)
						}
						ui.Text(c, row.name).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
					})
				})
				if chip.Clicked() {
					choose(row)
				}
			}
		}
		group(locales.ModelPickerRecent(), recent, false)
		if len(recent) > 0 && len(starred) > 0 {
			ui.Box(c).Width(8)
		}
		group(locales.ModelPickerStarred(), starred, true)
	})
}

// pickerModelLine is one model: its name and notes, chosen or not, and its star.
func pickerModelLine(c *ui.Context, menu pickMenu, id string, row pickModelRow, lit bool, choose func(pickModelRow)) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(2).Children(func() {
		ui.Column(c).Grow(1).MinWidth(0).Children(func() {
			if row.off() {
				switch note := row.offNote(); {
				case len(row.choices) == 1 && row.choices[0].group != "":
					menuItemOffBelow(c, row.name, row.mark()+" · "+note)
				case pausedNote(note) && menu.manage != nil:
					// 模型已暂停 · 去打开 (需求屏 10): Settings → AI is where it is switched back on.
					ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
						ui.Column(c).Grow(1).MinWidth(0).Children(func() { menuItemOff(c, row.name, locales.ModelPickerPaused()) })
						if ui.ButtonBase(c).Padding(1, 7).Radius(kit.RadiusControl).Border(1, p.ButtonLine).Label(locales.ModelPickerReopen() + " · " + row.name).Children(func() {
							ui.Text(c, locales.ModelPickerReopen()).FontSize(kit.FontCaption).TextColor(p.Accent)
						}).Clicked() {
							menu.manage()
						}
					})
				case shortOff(note):
					menuItemOff(c, row.name, note)
				default:
					menuItemOffBelow(c, row.name, note)
				}
				return
			}
			note := ""
			if row.latest {
				note = locales.TaskPickerLatest()
			}
			if menuItemMarked(c, row.name, note, row.below(), lit) {
				choose(row)
			}
		})
		if menu.prefs == nil {
			return
		}
		on := menu.prefs.isStarred(prefID(row))
		icon, color, tip := kit.IconStar, p.Ink3, locales.ModelPickerStar()
		if on {
			icon, color, tip = kit.IconStarFilled, p.Accent, locales.ModelPickerUnstar()
		}
		star := ui.ButtonBase(c).Padding(4).Radius(kit.RadiusControl).Label(tip + " · " + row.name).Tooltip(tip)
		if star.Hovered() {
			star.Background(p.Hover)
		}
		star.Children(func() { ui.Icon(c, icon).FontSize(13).TextColor(color) })
		if star.Clicked() {
			menu.prefs.star(prefID(row), !on)
		}
	})
}

// pickerTiers is the chosen model's 思考深度, one segment per tier, and its
// accounts when there are more than one.
func pickerTiers(c *ui.Context, menu pickMenu, row pickModelRow, accounts []string, say func(string) string,
	pickRow func(pickModelRow, string, bool, bool), pick func(pickModelRow, pickAt, bool)) {
	p := kit.Colors(c.Theme().Dark)
	inUse := row.has(menu.at)
	tiers := row.menuTiers(menu.at.account, menu.tierRank)
	others := row.accountChoices(menu.at.account)
	if len(tiers) == 0 && len(others) < 2 {
		return
	}
	ui.Box(c).Height(1).FillWidth().Background(p.Line)
	if len(tiers) > 0 {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Padding(2, 4).Wrap().Children(func() {
			ui.Text(c, locales.ModelPickerEffort()).FontSize(kit.FontBody).TextColor(p.Ink2)
			ui.Row(c).Gap(3).Padding(3).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
				for _, tier := range tiers {
					choice, note := row.choice(tier, true, accounts), ""
					if len(others) > 1 && (inUse || menu.stage) && choice.account != row.choice(tier, false, accounts).account {
						note = choice.accountLabel
					}
					off := false
					if menu.tierNote != nil {
						note, off = menu.tierNote(choice.account, tier)
					}
					shown := note
					if menu.tierNote == nil && shown == "" {
						shown = choice.mark // 按量 shows, without keeping the menu open
					}
					stays := note != ""
					pickerTier(c, say(tier), shown, off, inUse && tier == menu.at.tier, func() {
						// Moving to another account stays open on it, so it is seen;
						// the settings, which save each pick, say it before and close.
						pickRow(row, tier, true, !stays || menu.stage)
					})
				}
			})
			ui.Text(c, locales.ModelPickerEffortHint()).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	}
	if len(others) < 2 {
		return
	}
	ui.Row(c).Gap(6).AlignItems(ui.Center).Padding(2, 4).Wrap().Children(func() {
		ui.Text(c, locales.TaskPickerAccount()).FontSize(kit.FontBody).TextColor(p.Ink2)
		for _, choice := range others {
			chosen := inUse && choice.account == menu.at.account
			label := choice.accountLabel
			if choice.mark != "" {
				label += " · " + choice.mark
			}
			pickerTier(c, label, "", false, chosen, func() {
				tier := menu.at.tier
				if !inUse {
					tier = choice.defaultTier
				}
				pick(row, pickAt{choice.account, choice.model, choice.tierFor(tier)}, menu.stage)
			})
		}
	})
}

// pickerTier is one segment: its name, a note under it, greyed when off.
func pickerTier(c *ui.Context, name, note string, off, chosen bool, picked func()) {
	p := kit.Colors(c.Theme().Dark)
	label := name
	if note != "" {
		label += " · " + note
	}
	if off {
		ui.Column(c).Padding(3, 10).Gap(0).AlignItems(ui.Center).Children(func() {
			ui.Text(c, name).FontSize(kit.FontBody).TextColor(p.Ink3)
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
			}
		})
		return
	}
	item := ui.ButtonBase(c).Label(label).Padding(3, 10).Radius(5)
	color := p.Ink2
	switch {
	case chosen:
		item.Background(p.Card).Border(1, p.Line)
		color = p.InkStrong
	case item.Hovered():
		color = p.Ink
	}
	item.Children(func() {
		ui.Column(c).AlignItems(ui.Center).Children(func() {
			ui.Text(c, name).FontSize(kit.FontBody).TextColor(color)
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
			}
		})
	})
	if item.Clicked() {
		picked()
	}
}

// pausedNote: a row greyed because its model is paused in Settings, as a task's menu says it (已暂停) or New
// task's table does (在设置里暂停了).
func pausedNote(note string) bool {
	return note == locales.TaskModelPaused() || note == locales.TaskOptionsWhy("paused")
}
