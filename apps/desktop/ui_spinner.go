package main

import (
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// spinner is ui.Spinner while Heya is the app in front, and its spokes
// standing still while another app is: a spinner that shows draws a frame
// every 75 ms, so one running task kept a window nobody looked at from
// ever going idle and giving back its drawables.
func (a *App) spinner(c *ui.Context) ui.Element {
	if a.front {
		return ui.Spinner(c)
	}
	t := c.Theme()
	return ui.Icon(c, kit.IconSpinner).FontSize(t.FontSize * 1.25).TextColor(t.TextMuted)
}
