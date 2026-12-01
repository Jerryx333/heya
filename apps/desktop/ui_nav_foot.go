package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
)

// connectionLine is the column's foot: 完整记录 on the left, 设置 on the
// right with the link's dot on it ( 第 1 批: green online, amber on the
// way, red cut off); its word is the gear's tooltip, and also written by it
// while cut off, so a reason to act is not only a colour.
func (a *App) connectionLine(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	text, light := connectionWord(snapshot), connectionLight(snapshot)
	ui.Row(c).Padding(6, 10, 8, 18).Gap(8).AlignItems(ui.Center).BorderWidth(1, 0, 0, 0).BorderColor(p.Line).Children(func() {
		ui.Box(c).Shrink(0).Children(func() { a.fullRecordLink(c) })
		ui.Spacer(c)
		if light == lightCut {
			ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Danger).SingleLine().Shrink(1).MinWidth(0)
		}
		a.settingsButton(c, light, text)
	})
}

type linkLight int

const (
	lightOnline linkLight = iota
	lightOnTheWay
	lightCut
)

// connectionLight is the dot's colour: online; connecting, reconnecting or
// changing sessions; else cut off.
func connectionLight(snapshot appstate.Snapshot) linkLight {
	switch {
	case snapshot.Connection == appstate.Connected && snapshot.Session.Rotating:
		return lightOnTheWay
	case snapshot.Connection == appstate.Connected:
		return lightOnline
	case snapshot.Connection == appstate.Connecting || snapshot.Connection == appstate.Reconnecting || snapshot.Connection == appstate.Starting || snapshot.Connection == appstate.WaitingForOwner:
		return lightOnTheWay
	}
	return lightCut
}
