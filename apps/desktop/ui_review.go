package main

import (
	"heya/apps/desktop/locales"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The review page (docs/design.md「Mac App 的复盘页」): heya's open items,
// the project cards and the research
// reports (internal/pages/research). Only the Mac on
// heya's own machine gets it; the group stays hidden until the to-do list has
// been read once, and for good after a 403 local-only.
const (
	selTodos    = "review:todos"
	selProjects = "review:projects"
)

func reviewShown(s appstate.Snapshot) bool { return s.Review.Ready && !s.Review.Hidden }

func (a *App) selectReview(page string) {
	from := a.sel
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = page, "", "", false
	a.state.CloseTaskView()
	ctx := a.context()
	// Coming into 成果, its tabs' counts are read too ( 第 4 批).
	if highlightsPart(page) == partOutputs && highlightsPart(from) != partOutputs {
		research := page != selResearch && slices.Contains(reviewPages(a.state.Snapshot()), selResearch)
		// Not while 项目 shows a search: its list stays; the count is kept from the last read of all (复核).
		projects := page != selProjects && a.projects.Query() == ""
		a.run(func() {
			if research {
				a.state.RefreshResearch(ctx)
			}
			if projects {
				a.state.RefreshProjects(ctx, "")
			}
		})
	}
	switch page {
	case selTodos:
		a.run(func() { a.state.RefreshTodos(ctx) })
	case selProjects:
		a.projects.Enter()
	case selResearch:
		a.research.Enter(from != selResearch)
	case selGitHub:
		// Each visit starts at the newest day.
		a.github.Left()
		a.run(func() { a.state.RefreshGitHub(ctx) })
	case selToolkit:
		a.run(func() { a.state.RefreshToolkit(ctx) })
	case selOutputs:
		a.outputsErr = ""
		a.run(func() { a.state.RefreshOutputs(ctx) })
	}
}

// reviewPages is the Review group's rows in order: the files tasks made once
// there are some, the core's own, then the pages beside them that heya
// has.
func reviewPages(s appstate.Snapshot) []string {
	var pages []string
	if s.Review.HasOutputs() {
		pages = append(pages, selOutputs)
	}
	pages = append(pages, selTodos, selProjects)
	for _, page := range []struct{ sel, name string }{{selResearch, "research"}, {selGitHub, "github"}, {selToolkit, "toolkit"}} {
		if s.Review.HasPage(page.name) {
			pages = append(pages, page.sel)
		}
	}
	return pages
}

func (a *App) reviewPane(c *ui.Context, s appstate.Snapshot) {
	if !reviewShown(s) {
		ui.Text(c, locales.ReviewLocalOnly()).Padding(24)
		return
	}
	switch a.sel {
	case selTodos:
		a.todos.View(c, s.Review, pageSide)
	case selResearch:
		a.research.View(c, s.Review, s.Tasks, pageSide)
	case selGitHub:
		a.github.View(c, s.Review, pageSide)
	case selToolkit:
		a.toolkit.View(c, s.Review)
	case selOutputs:
		a.outputsPane(c, s.Review)
	default:
		a.projects.View(c, s.Review, s.Tasks, pageSide)
	}
}

// tabNote is the line at the top of one of 成果's tabs: what it holds now;
// the tab itself is its title ( 第 4 批).
func tabNote(c *ui.Context, note string) {
	if note != "" {
		ui.Text(c, note).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2)
	}
}

func reviewTitle(c *ui.Context, title, note string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(4).Children(func() {
		ui.Text(c, title).FontSize(kit.FontTitle).Bold().TextColor(p.Ink)
		if note != "" {
			ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
	})
}

// searchHint says what Search covers, under the search row until the first
// search: the Macs and the collection time heya gives, or in general before it
// has (or when it is too old to).
func searchHint(info heyaapi.ReviewInfo) string {
	where, when := locales.ReviewMacs(), locales.ReviewMorning()
	if n := len(info.Machines); n == 1 {
		where = info.Machines[0]
	} else if n > 1 {
		where = locales.ReviewMachineList(strings.Join(info.Machines[:n-1], locales.CommonListSeparator()), info.Machines[n-1])
	}
	if info.At != "" {
		when = locales.ReviewTomorrow(info.At)
	}
	return locales.ReviewSearchHint(where, when)
}

func projectField(c *ui.Context, label string, field func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(4).FillWidth().Children(func() {
		ui.Text(c, label).FontSize(kit.FontCaption).TextColor(p.Ink2)
		field()
	})
}
