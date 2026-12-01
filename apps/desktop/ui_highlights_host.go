package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"time"
)

type highlightsHost struct{ a *App }

func (h highlightsHost) Loading(c *ui.Context)                    { h.a.skeleton(c, kit.SkeletonDoc, "") }
func (h highlightsHost) Todos(c *ui.Context, s appstate.Snapshot) { h.a.todosSection(c, s) }
func (h highlightsHost) Refresh() {
	ctx := h.a.context()
	h.a.run(func() { h.a.state.RefreshHighlights(ctx) })
}
func (h highlightsHost) RecheckClaude() {
	ctx := h.a.context()
	h.a.run(func() { h.a.state.RecheckClaudeAlert(ctx) })
}
func (h highlightsHost) Dismiss(item heyaapi.HighlightItem) {
	ctx := h.a.context()
	h.a.run(func() { h.a.state.DismissHighlight(ctx, item) })
}
func (h highlightsHost) PendingCard(c *ui.Context, card appstate.Card, s appstate.Snapshot) {
	h.a.cardView(c, card, s, true)
}
func (h highlightsHost) FocusRemaining() time.Duration {
	if h.a.focusEventID == 0 {
		return 0
	}
	return h.a.focusUntil.Sub(h.a.now())
}
func (h highlightsHost) Markdown(c *ui.Context, text string) { h.a.markdownView(c, text, false) }
func (highlightsHost) Clock(at int64) string                 { return clockText(at) }
func (h highlightsHost) Reply(item heyaapi.HighlightItem, title string, tasks []heyaapi.Task) {
	h.a.replyHighlight(item, title, tasks)
}
func (h highlightsHost) NewTask(text string) { h.a.githubNewTask(text) }
func (h highlightsHost) OpenTask(id int64)   { h.a.selectTask(id) }
func (h highlightsHost) Now() time.Time      { return h.a.now() }

func (a *App) highlightsPane(c *ui.Context, s appstate.Snapshot) {
	a.highlights.View(c, s, highlightCards(s), pageSide)
}
