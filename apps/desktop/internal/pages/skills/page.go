package skills

import (
	"context"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Host supplies the shell operations used by the skills page.
type Host interface {
	// State provides shared state to UI-thread rendering and background actions.
	State() *appstate.State
	// Context is obtained on the UI thread for background requests.
	Context() context.Context
	// Run is called on the UI thread and runs fn in the background.
	Run(fn func())
	// ShowQuestion is called during UI rendering and calls q.Answer on the UI thread.
	ShowQuestion(q kit.Question)
	// Skeleton is called during UI rendering.
	Skeleton(c *ui.Context, label string) ui.Element
	// MenuButton is called during UI rendering.
	MenuButton(c *ui.Context, key, label string) (ui.Element, *bool)
	// ChooseFolder is called during UI rendering and calls then on the UI thread.
	ChooseFolder(then func(string))
	// OpenTask is called on the UI thread. It calls done on the UI thread before showing the task.
	OpenTask(req heyaapi.CreateTaskRequest, done func(error))
	// StartStarter is called during UI rendering to show a new-task draft with the given prompt.
	StartStarter(prompt string)
}

// Page owns the skills page's form and its dialogs.
type Page struct {
	host Host
	form form
}

func New(h Host) *Page { return &Page{host: h} }

func (p *Page) Modals(c *ui.Context) {
	p.skillDetailModal(c)
	p.skillConfirmModal(c)
}

func (p *Page) Left() { p.form.detail = "" }

// Segment is the page header's 在用/精选.
func (page *Page) Segment(c *ui.Context, list *heyaapi.SkillsResponse) {
	chosen := 1
	if page.form.showsInstalled(list) {
		chosen = 0
	}
	kit.SettingsSegment(c, []string{locales.SettingsSegmentInUse(), locales.SettingsSegmentFeatured()}, chosen, func(i int) {
		page.form.installed, page.form.picked = i == 0, true
	})
}
