package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
)

type devicesHost struct{ a *App }

func (h devicesHost) Account(c *ui.Context)                                { h.a.cloudTab(c) }
func (h devicesHost) AccountDevices(c *ui.Context, s appstate.StandbyView) { h.a.cloudDevices(c, s) }
func (h devicesHost) MainMac(c *ui.Context, s appstate.StandbyView, owner bool) {
	h.a.mainMacRows(c, s, owner)
}
func (h devicesHost) OtherComputers(c *ui.Context) { h.a.otherComputers(c) }
func (h devicesHost) ConnectionMenu(c *ui.Context, key, label string) (ui.Element, *bool) {
	return h.a.settingsMenuButton(c, key, label)
}
func (h devicesHost) Unpair()                                  { h.a.confirmUnpair() }
func (h devicesHost) Route(c *ui.Context, s appstate.Snapshot) { h.a.routeRow(c, s) }
func (devicesHost) Section(c *ui.Context, title, note string, body func()) {
	seatSection(c, title, note, body)
}
func (devicesHost) Info(c *ui.Context, label, value string, mono bool) {
	infoRow(c, label, value, mono)
}
func (devicesHost) Status(c *ui.Context, text, state string) { settingsStatus(c, text, state) }
func (a *App) devicesTab(c *ui.Context, s appstate.Snapshot) {
	a.devices.View(c, s, a.cloud != nil, a.cloud != nil && a.cloud.session != nil)
}
