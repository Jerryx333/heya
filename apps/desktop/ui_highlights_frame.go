package main

import (
	"heya/apps/desktop/internal/pages/highlights"
	"slices"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// 要事 holds three parts ( 第 1 批, 统一设计「主窗口骨架」): 要处理 ⌘1 (the
// highlights, with the open to-dos), 今天 ⌘2 (the day's overview, once a row
// of its own) and 成果 (the files, research, GitHub picks, projects and the
// work-record search, once the Review group). The column has one row for all
// of them; the page's head switches between them.
const (
	partPending = iota
	partToday
	partOutputs
)

// pageSide is 要事's left and right edge: its head, 成果's tabs and every
// part's content start at it ( 细节普查: there were three, 24, 32 and 36).
const pageSide = 36

// achievementPages are 成果's pages, in their tabs' order (统一设计: 文件 ·
// 调研 · 精选 · 项目; the work records are searched from ⌘K).
var achievementPages = []string{selOutputs, selResearch, selGitHub, selProjects}

// highlightsPart is which part of 要事 a choice is, -1 when none.
func highlightsPart(sel string) int {
	switch {
	case sel == selHighlights || sel == selTodos: // 全部待办 opens from 要处理
		return partPending
	case sel == selToday:
		return partToday
	case slices.Contains(achievementPages, sel):
		return partOutputs
	}
	return -1
}

// achievementsShown are 成果's pages this heya has: only heya's own Mac
// has them (reviewShown), files once there are some, the side pages heya serves.
func achievementsShown(s appstate.Snapshot) []string {
	if !reviewShown(s) {
		return nil
	}
	has := reviewPages(s)
	var pages []string
	for _, page := range achievementPages {
		if slices.Contains(has, page) {
			pages = append(pages, page)
		}
	}
	return pages
}

// selectAchievements opens 成果 on its first page.
func (a *App) selectAchievements(s appstate.Snapshot) {
	if pages := achievementsShown(s); len(pages) > 0 {
		a.files.FilterTask(0)
		a.selectReview(pages[0])
	}
}

// highlightsFrame is 要事: its head with the three parts, then the part chosen.
func (a *App) highlightsFrame(c *ui.Context, s appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	part := highlightsPart(a.sel)
	ui.Column(c).Grow(1).FillHeight().FillWidth().Children(func() {
		ui.Row(c).FillWidth().Padding(20, pageSide, 12, pageSide).Gap(16).AlignItems(ui.Center).Wrap().
			BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
			ui.Column(c).Gap(4).Grow(1).MinWidth(240).Children(func() {
				ui.Text(c, locales.HighlightsTitle()).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong)
				subtitle := locales.HighlightsSubtitle()
				if part == partOutputs {
					subtitle = locales.HighlightsSubtitleOutputs() // 统一规范版「要事 · 成果」
				}
				ui.Text(c, subtitle).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			a.highlightsParts(c, s, part)
		})
		if part == partOutputs {
			a.achievementTabs(c, s)
		}
		ui.Column(c).Grow(1).FillWidth().MinHeight(0).Children(func() {
			switch part {
			case partToday:
				a.todayPane(c)
			case partOutputs:
				a.reviewPane(c, s)
			case partPending:
				if a.sel == selTodos {
					a.reviewPane(c, s) // every to-do, by where it came from, the done ones too
					return
				}
				a.highlightsPane(c, s)
			default:
				a.highlightsPane(c, s)
			}
		})
	})
}

// highlightsParts is the head's segments: 要处理 with how much waits and ⌘1,
// 今天 with ⌘2, 成果 when this heya has it.
func (a *App) highlightsParts(c *ui.Context, s appstate.Snapshot, part int) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(3).Padding(3).Radius(kit.RadiusControl).Background(p.Card2).Shrink(0).Children(func() {
		segment := func(i int, name, key string, count int, pick func()) {
			on := i == part
			item := ui.ButtonBase(c).Label(name).Padding(4, 12).Radius(5)
			color := p.Ink2
			switch {
			case on:
				item.Background(p.Card).Border(1, p.Line)
				color = p.InkStrong
			case item.Hovered():
				color = p.Ink
			}
			item.Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Text(c, name).FontSize(kit.FontBody).TextColor(color)
					if count > 0 {
						ui.Textf(c, "%d", count).FontSize(kit.FontCaption).TextColor(p.Ink3)
					}
					if key != "" {
						shortcutChip(c, key)
					}
				})
			})
			if item.Clicked() && !on {
				pick()
			}
		}
		segment(partPending, locales.HighlightsPartPending(), shortcutSymbols(a.shortcut("highlights")), highlightsWaiting(s), a.selectHighlights)
		segment(partToday, locales.HighlightsPartToday(), shortcutSymbols(a.shortcut("today")), 0, a.selectToday)
		if kit.CompactOutlineButton(c, locales.AutopilotReport()).Clicked() {
			a.selectAutopilotReport()
		}
		if len(achievementsShown(s)) > 0 {
			segment(partOutputs, locales.HighlightsPartOutputs(), "", 0, func() { a.selectAchievements(s) })
		}
	})
}

// achievementTabs are 成果's pages under the head ( 第 4 批, 统一规范版
// 「要事 · 成果」): segments with how many each holds once read, and on 文件
// the filter at the row's end.
func (a *App) achievementTabs(c *ui.Context, s appstate.Snapshot) {
	pages := achievementsShown(s)
	if len(pages) < 2 && a.sel != selOutputs {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	// 项目's count is of all of them: kept from the last read of all, not a search's matches.
	if r := s.Review; r.ProjectsReady && r.ProjectsQuery == "" {
		a.projectsTotal = len(r.Projects)
	}
	names := map[string]string{selOutputs: locales.HighlightsTabFiles(), selResearch: locales.ReviewResearch(),
		selGitHub: locales.HighlightsTabPicks(), selProjects: locales.ReviewProjects()}
	ui.Row(c).FillWidth().Gap(12).Padding(14, pageSide, 0, pageSide).AlignItems(ui.Center).Wrap().Children(func() {
		ui.Row(c).Gap(3).Padding(3).Radius(kit.RadiusControl).Background(p.Card2).Shrink(0).Children(func() {
			for _, page := range pages {
				on := a.sel == page
				tab := ui.ButtonBase(c).Label(names[page]).Padding(4, 12).Radius(5)
				color := p.Ink2
				switch {
				case on:
					tab.Background(p.Card).Border(1, p.Line)
					color = p.InkStrong
				case tab.Hovered():
					color = p.Ink
				}
				tab.Children(func() {
					ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
						ui.Text(c, names[page]).FontSize(kit.FontBody).TextColor(color)
						n := achievementCount(s.Review, page)
						if page == selProjects {
							n = a.projectsTotal
						}
						if n > 0 {
							ui.Textf(c, "%d", n).FontSize(kit.FontCaption).TextColor(p.Ink3)
						}
					})
				})
				if tab.Clicked() && !on {
					if page == selOutputs {
						a.files.FilterTask(0)
					}
					a.selectReview(page)
				}
			}
		})
		ui.Spacer(c)
		if a.sel == selOutputs {
			a.files.Filter(c)
		}
	})
}

// achievementCount is how many a tab holds once read: the files, the
// reports (the projects' is a.projectsTotal); 0 shows none.
func achievementCount(r appstate.ReviewView, page string) int {
	switch page {
	case selOutputs:
		if r.OutputsReady {
			return len(r.Outputs)
		}
	case selResearch:
		if r.ResearchReady {
			return len(r.Research)
		}
	}
	return 0
}

// highlightsWaiting is how much 要处理 holds: the live alerts, the alerts and the cards.
func highlightsWaiting(s appstate.Snapshot) int {
	h := s.Highlights
	if !h.Ready {
		return 0
	}
	return len(h.Data.Pending.Live) + len(h.Data.Pending.Alerts) + len(highlightCards(s))
}

// todosSection is 要处理's 待办: the open to-dos, once the Review group's own page.
func (a *App) todosSection(c *ui.Context, s appstate.Snapshot) {
	if !reviewShown(s) {
		return
	}
	var open []int
	for i, item := range s.Review.Todos {
		if item.ClosedAt == 0 {
			open = append(open, i)
		}
	}
	// The heading and 全部待办 stay with nothing open: the done ones of the
	// last week are still there to look at.
	ui.Column(c).Gap(10).FillWidth().Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			highlights.Heading(c, locales.ReviewTodos(), len(open))
			ui.Spacer(c)
			if kit.AccentTextButton(c, locales.HighlightsAllTodos()).Clicked() {
				a.selectReview(selTodos)
			}
		})
		if s.Review.TodosErr != "" {
			kit.ErrorRow(c, s.Review.TodosErr)
		}
		if len(open) == 0 && s.Review.TodosErr == "" {
			ui.Text(c, locales.ReviewNothing()).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink3)
			return
		}
		if len(open) == 0 {
			return
		}
		kit.NavGroup(c, func() {
			for n, i := range open {
				if n > 0 {
					kit.NavRule(c)
				}
				a.todos.Row(c, s.Review.Todos[i])
			}
		})
	})
}

// openToday is ⌘2 from the menu: the main window on 要事 · 今天.
func (a *App) openToday() {
	a.openMain()
	a.uiUpdate(a.selectToday)
}
