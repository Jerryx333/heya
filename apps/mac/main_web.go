//go:build js

package main

import (
	"context"
	"log"
	"syscall/js"

	"github.com/egoist/mygo"

	"pal/apps/mac/internal/appstate"
	"pal/apps/mac/internal/demo"
)

// The website's demo (decided): the same App, its pal made up in
// the page (internal/demo). No sign-in, agreement or first-run guide, no
// tray, reports or local settings watch: a page has none of them.
func main() {
	pal := demo.New(demo.Options{English: demo.English()})
	a := newAppWith(appstate.Deps{Store: demo.PairedStore(), NewClient: pal.NewClient, DeviceName: func() string { return "演示 Mac" }}) // l10n:content made-up device
	a.web = true
	mygo.App.SetName("Heya")
	mygo.App.OnLocaleChanged(func(string) { a.relabel() })
	// A report counts as read only while the window is in front, as on a Mac.
	mygo.App.OnDidBecomeActive(func() { a.setFront(true) })
	mygo.App.OnDidResignActive(func() { a.setFront(false) })
	mygo.App.WhenReady(func() { a.readyWeb(pal) })
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func (a *App) readyWeb(pal *demo.Server) {
	a.mu.Lock()
	a.ctx, a.cancel = context.WithCancel(context.Background())
	a.mu.Unlock()
	ctx := a.context()
	a.loadLanguage()
	go pal.Run(ctx)
	demo.OnHidden(pal.Pause)
	a.createMainWindow()
	a.setFront(mygo.App.IsActive())
	go a.state.Start(ctx)
	// The walk-through asks which requests no demo route answered (want none).
	js.Global().Set("heyaDemoMissing", js.FuncOf(func(js.Value, []js.Value) any {
		out := []any{}
		for _, m := range pal.Missing() {
			out = append(out, m)
		}
		return out
	}))
	// The page's 关闭设置 (web-demo/index.html): a page has no window buttons.
	js.Global().Set("heyaCloseSettings", js.FuncOf(func(js.Value, []js.Value) any {
		a.mu.Lock()
		win := a.settingsWin
		a.mu.Unlock()
		if win != nil {
			win.Close()
		}
		return nil
	}))
}
