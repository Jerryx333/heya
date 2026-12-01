package main

import (
	"os/exec"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The Outputs page (老板在  同意：Heya 朋友版先做开箱例子和成果页):
// the files tasks made, as their reports named them on 「成果：」 lines. Each
// previews with Quick Look, opens, shows in Finder or drags out; a report's
// 「N outputs」 opens the page on its task. It sits in the Review group and
// shows once heya has one (GET /api/todos' pages).
const selOutputs = "review:outputs"

// outputsView is the shell's side of the page (main UI thread): the actions
// reach the desktop and tests replace them.
type outputsView struct {
	look   func(path string) error
	open   func(path string) error
	reveal func(path string)
	// On another Mac than heya's: here says whether a file is on
	// this disk, fetch gets it from heya into cache, fetching names the
	// one coming now.
	here     func(heyaapi.Output) bool
	fetch    outputFetch
	cache    string
	fetching string
}

func (o *outputsView) quickLook(path string) error {
	if o.look != nil {
		return o.look(path)
	}
	// Quick Look's panel, as Space in Finder; it opens what it cannot show
	// as a plain icon, which Open is next to.
	return exec.Command("/usr/bin/qlmanage", "-p", path).Start()
}

func (o *outputsView) openPath(path string) error {
	if o.open != nil {
		return o.open(path)
	}
	return mygo.Shell.OpenPath(path)
}

func (o *outputsView) showInFinder(path string) {
	if o.reveal != nil {
		o.reveal(path)
		return
	}
	mygo.Shell.ShowItemInFolder(path)
}

// showOutputs opens the page, on one task's files or (0) all of them.
func (a *App) showOutputs(task int64) {
	a.files.FilterTask(task)
	a.selectReview(selOutputs)
}

// outputAction runs an action on a file and says why it failed, if it did.
func (a *App) outputAction(do func() error) {
	a.outputsErr = ""
	if err := do(); err != nil {
		a.outputsErr = deferredText("outputsOpenFailed", map[string]any{"name": err.Error()})
	}
}

// reportOutputs is the line under a report that named files: how
// many, opening the Outputs page on the task.
func (a *App) reportOutputs(c *ui.Context, task int64, entry heyaapi.TaskTimelineEntry) {
	if entry.Outputs <= 0 {
		return
	}
	label := locales.OutputsCount(entry.Outputs)
	p := kit.Colors(c.Theme().Dark)
	link := ui.ButtonBase(c).AlignSelf(ui.Start).Label(locales.OutputsShowCount(entry.Outputs)).Padding(6, 10).Radius(kit.RadiusControl).Border(1, p.Line)
	if link.Hovered() {
		link.Background(p.Card2)
	}
	link.Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Icon(c, kit.IconFolder).FontSize(13).TextColor(p.Accent)
			ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Accent).Unselectable()
		})
	})
	if link.Clicked() {
		a.showOutputs(task)
	}
}
