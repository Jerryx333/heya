package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

const selResearch = "review:research"

type researchHost struct {
	*appstate.State
	a *App
}

func (h researchHost) Context() context.Context { return h.a.context() }
func (h researchHost) Run(work func())          { h.a.run(work) }
func (h researchHost) Update(apply func())      { h.a.uiUpdate(apply) }
func (h researchHost) Ask(title, message, detail, yes string) bool {
	return h.a.ask(title, message, detail, yes)
}
func (h researchHost) AskDanger(title, message, detail, yes string) bool {
	return h.a.askDanger(title, message, detail, yes)
}
func (h researchHost) Reports() []heyaapi.ResearchReport { return h.State.Snapshot().Review.Research }
func (h researchHost) Confirming() bool                 { return h.a.asking != nil }
func (researchHost) DisplayText(text string) string     { return displayText(text) }
func (researchHost) DeferredText(key string, args map[string]any) string {
	return deferredText(key, args)
}
func (researchHost) Title(c *ui.Context, title, note string)         { reviewTitle(c, title, note) }
func (researchHost) TabNote(c *ui.Context, note string)              { tabNote(c, note) }
func (researchHost) Field(c *ui.Context, label string, field func()) { projectField(c, label, field) }
func (h researchHost) Spinner(c *ui.Context)                         { h.a.spinner(c) }
func (h researchHost) Skeleton(c *ui.Context, shape kit.SkeletonShape, label string) ui.Element {
	return h.a.skeleton(c, shape, label)
}
func (h researchHost) Markdown(c *ui.Context, text string, active bool) {
	h.a.markdownView(c, text, active)
}
