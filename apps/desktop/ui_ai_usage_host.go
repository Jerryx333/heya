package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"time"
)

type usageHost struct{ a *App }

func (h usageHost) Available() bool { return h.a.state != nil }
func (h usageHost) Now() time.Time  { return h.a.now() }
func (h usageHost) Read(done func(heyaapi.AppUsage, error)) {
	a := h.a
	ctx := a.context()
	a.run(func() { value, err := a.state.Usage(ctx); a.uiUpdate(func() { done(value, err) }) })
}
func (usageHost) Body(c *ui.Context, body func())           { aiPageBody(c, body) }
func (usageHost) Heading(c *ui.Context, title, note string) { aiDetailHeading(c, title, note) }
func (h usageHost) Spinner(c *ui.Context)                   { h.a.spinner(c) }
func (usageHost) Mark(c *ui.Context, name string)           { aiProviderMark(c, name, false) }
func (usageHost) AccountName(name string) string            { return accountName(name) }
