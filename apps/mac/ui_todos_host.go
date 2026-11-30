package main

import "github.com/egoist/mygo/ui"

type todosHost struct{ a *App }

func (todosHost) Title(c *ui.Context, title, note string)  { reviewTitle(c, title, note) }
func (h todosHost) Relative(ms int64) string               { return h.a.relative(ms) }
func (todosHost) FieldError(c *ui.Context, message string) { fieldError(c, message) }
func (h todosHost) Complete(id int64, note string, done func(string)) {
	a := h.a
	ctx := a.context()
	a.run(func() {
		failure := a.state.CloseTodo(ctx, id, note)
		a.uiUpdate(func() { done(failure) })
	})
}
