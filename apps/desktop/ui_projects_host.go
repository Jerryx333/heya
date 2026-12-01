package main

import (
	"context"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
)

type projectsHost struct {
	*appstate.State
	a *App
}

func (h projectsHost) Context() context.Context                 { return h.a.context() }
func (h projectsHost) Run(work func())                          { h.a.run(work) }
func (h projectsHost) Update(apply func())                      { h.a.uiUpdate(apply) }
func (h projectsHost) ChooseFolder(title, button string) string { return h.a.pickFolder(title, button) }
func (h projectsHost) ConfirmDelete(title, message, detail, yes string) bool {
	return h.a.askDanger(title, message, detail, yes)
}
func (h projectsHost) Relative(at int64) string                      { return h.a.relative(at) }
func (h projectsHost) Spinner(c *ui.Context)                         { h.a.spinner(c) }
func (projectsHost) Title(c *ui.Context, title, note string)         { reviewTitle(c, title, note) }
func (projectsHost) TabNote(c *ui.Context, note string)              { tabNote(c, note) }
func (projectsHost) Field(c *ui.Context, label string, field func()) { projectField(c, label, field) }
func (projectsHost) Problem(c *ui.Context, message string, input bool) {
	problemLine(c, message, input)
}

// dialogFolder is pickFolder in the App: the system folder dialog.
func (a *App) dialogFolder(title, button string) string {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: a.mainWindow(), Title: title, ButtonLabel: button, Directory: true})
	if err != nil || len(paths) == 0 {
		return ""
	}
	return paths[0]
}
