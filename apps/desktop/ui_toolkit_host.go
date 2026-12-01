package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

const selToolkit = "review:toolkit"

type toolkitHost struct{ a *App }

func (toolkitHost) Title(c *ui.Context, title, note string) { reviewTitle(c, title, note) }
func (h toolkitHost) OpenAll() {
	h.a.openMain()
	h.a.uiUpdate(func() { h.a.selectReview(selToolkit) })
}
func (h toolkitHost) OpenTask(id int64) {
	h.a.selectTask(id)
	h.a.showMain()
}
func (h toolkitHost) StartUpgrade(prompt string, done func(int64, error)) {
	a := h.a
	snapshot := a.state.Snapshot()
	request := heyaapi.CreateTaskRequest{Prompt: prompt, Seat: a.taskSeat(snapshot)}
	a.withTaskModel(snapshot, &request)
	ctx := a.context()
	a.run(func() {
		id, err := a.state.CreateTask(ctx, request)
		a.uiUpdate(func() { done(id, err) })
	})
}
