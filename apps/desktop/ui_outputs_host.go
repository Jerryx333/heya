package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

type outputsHost struct{ a *App }

func (h outputsHost) FileStatus() (string, string)       { return h.a.outputs.fetching, h.a.outputsErr }
func (outputsHost) DisplayText(s string) string          { return displayText(s) }
func (h outputsHost) Relative(at int64) string           { return h.a.relative(at) }
func (outputsHost) SizeText(n int64) string              { return humanSize(n) }
func (h outputsHost) OpenTask(id int64)                  { h.a.selectTask(id) }
func (h outputsHost) IsLocal(output heyaapi.Output) bool  { return h.a.outputs.isHere(output) }
func (outputsHost) FileIcon(c *ui.Context, icon *ui.SVG) { navIcon(c, icon, false) }
func (h outputsHost) Preview(output heyaapi.Output)       { h.a.withOutput(output, h.a.outputs.quickLook) }
func (h outputsHost) OpenFile(output heyaapi.Output)      { h.a.withOutput(output, h.a.outputs.openPath) }
func (h outputsHost) Reveal(output heyaapi.Output) {
	h.a.withOutput(output, func(path string) error { h.a.outputs.showInFinder(path); return nil })
}
func (h outputsHost) MenuOpen(key string) *bool { return h.a.agentMenu(key) }
func (outputsHost) MenuAction(c *ui.Context, label string, disabled bool) bool {
	return taskActionRow(c, taskAction{label: label, disabled: disabled})
}

func (a *App) outputsPane(c *ui.Context, r appstate.ReviewView) {
	w, _ := c.Size()
	pane := w - a.navWidth()
	if _, side := a.sideShown(); side && !a.sideOverlays(w) {
		pane -= sideWidth
	}
	a.files.View(c, r, pane, pageSide)
}
