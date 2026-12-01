package main

import (
	"heya/apps/desktop/locales"
	"runtime"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
)

// Starters (老板在  同意：Heya 朋友版先做开箱例子和成果页): on a heya
// with no task yet, a friend who just set Heya up, the new task form offers a
// few tasks to start with one click, so they see what Heya does. Only these
// words go: general work any Claude Code or Codex can do on any Mac, nothing
// of the owner's skills or setup. What they make goes in ~/Heya (outside the
// folders macOS asks about) and comes back on 「成果：」 lines for Outputs.
type starter struct {
	title, note string
	// prompt is the task; empty with fill, which goes in the box to finish.
	prompt, fill string
	// folder asks for the folder the task works in first.
	folder bool
}

func starters() []starter {
	all := []starter{
		{
			title:  locales.StartersTidy(),
			note:   locales.StartersTidyNote(),
			folder: true,
			prompt: locales.StartersPrompt1(),
		},
		{
			title: locales.StartersResearch(),
			note:  locales.StartersResearchNote(),
			fill:  locales.StartersPrompt4(),
		},
	}
	if runtime.GOOS == "windows" {
		return all
	}
	return []starter{
		all[0],
		{title: locales.StartersCheck(), note: locales.StartersCheckNote(), prompt: locales.StartersPrompt2()},
		{title: locales.StartersApps(), note: locales.StartersAppsNote(), prompt: locales.StartersPrompt3()},
		all[1],
	}
}

// showStarters is whether the form offers them: heya has said it has no task
// at all, open or closed (before the list is read, nothing shows).
func showStarters(s appstate.Snapshot) bool { return s.Tasks != nil && len(s.Tasks) == 0 }

func (a *App) startersView(c *ui.Context, snapshot appstate.Snapshot) {
	if !showStarters(snapshot) {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(10).FillWidth().Margin(10, 0, 0, 0).Children(func() {
		ui.Text(c, locales.StartersTitle()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		// Outputs is only on the Mac heya runs on, as all of Review.
		if reviewShown(snapshot) {
			ui.Text(c, locales.StartersOutputs()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		// Two to a row, sharing the box's whole width: the cards end where the
		// box above ends ( 细节普查: they stopped short of it).
		all := starters()
		for i := 0; i < len(all); i += 2 {
			ui.Row(c).Gap(10).FillWidth().Children(func() {
				for _, s := range all[i:min(i+2, len(all))] {
					a.starterCard(c, snapshot, s)
				}
				if i+1 >= len(all) {
					ui.Box(c).Grow(1).Basis(0) // an odd last card keeps half the width
				}
			})
		}
	})
}

func (a *App) starterCard(c *ui.Context, snapshot appstate.Snapshot, s starter) {
	p := kit.Colors(c.Theme().Dark)
	card := ui.ButtonBase(c).Grow(1).Basis(0).MinWidth(0).Height(68).Padding(12, 14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).
		Label(s.title).Disabled(a.taskCreating)
	if card.Hovered() {
		card.Border(1, p.AccentLine)
	}
	card.Children(func() {
		ui.Row(c).Grow(1).AlignItems(ui.Center).Children(func() {
			ui.Column(c).Gap(4).Grow(1).Children(func() {
				ui.Text(c, s.title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).Unselectable()
				ui.Text(c, s.note).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Unselectable()
			})
		})
	})
	if card.Clicked() {
		a.startStarter(snapshot, s)
	}
}

// startStarter starts one: in a folder chosen first if it asks for one; one
// that leaves words to fill in puts them in the box instead.
func (a *App) startStarter(snapshot appstate.Snapshot, s starter) {
	if s.fill != "" {
		a.newDraft, a.focusNew = s.fill, true
		return
	}
	if s.folder {
		dir := a.pickFolder(locales.StartersChooseFolder(), locales.StartersChoose())
		if dir == "" {
			return
		}
		a.newDir = dir
		a.rememberDir(dir)
	}
	a.submitTask(snapshot, s.prompt, nil)
}

// startedShown is how long the toast for a started task shows.
const startedShown = 3 * time.Second

// startedToast is Task  started at the top of the form for a moment after
// Send; a click on it opens the task (老板 「任务创建成功不用跳转到详情页，
// 停留在这里弹一个 toast 就可以了」).
func (a *App) startedToast(c *ui.Context, p kit.Palette) {
	if a.startedTask == 0 {
		return
	}
	if a.startedAt.IsZero() {
		// From the first frame that shows it, on the window's clock.
		a.startedAt = c.Now()
	}
	left := startedShown - c.Now().Sub(a.startedAt)
	if left <= 0 {
		return
	}
	c.After(left)
	id := a.startedTask
	toast := ui.ButtonBase(c).Padding(8, 14).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
		Shadow(0, 8, 24, 0, kit.ShadowColor(p, 0.14)).Tooltip(locales.StartersOpenTask()).
		Attach(ui.AnchorTop, ui.AnchorTop).Top(16)
	toast.Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.StartersStarted(int(id))).FontSize(kit.FontBody).TextColor(p.Ink).Unselectable()
			ui.Text(c, locales.StartersOpen()).FontSize(kit.FontBody).TextColor(p.Accent).Unselectable()
		})
	})
	if toast.Clicked() {
		a.startedTask = 0
		a.selectTask(id)
	}
}
