package devices

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type Host interface {
	Account(*ui.Context)                                            // UI thread.
	AccountDevices(*ui.Context, appstate.StandbyView)               // UI thread.
	MainMac(*ui.Context, appstate.StandbyView, bool)                // UI thread.
	OtherComputers(*ui.Context)                                     // UI thread.
	ConnectionMenu(*ui.Context, string, string) (ui.Element, *bool) // UI thread.
	Unpair()                                                        // UI thread, opens the shell confirmation.
	Route(*ui.Context, appstate.Snapshot)                           // UI thread.
	Section(*ui.Context, string, string, func())                    // UI thread, draws the callback on UI.
	Info(*ui.Context, string, string, bool)                         // UI thread.
	Status(*ui.Context, string, string)                             // UI thread.
}
type Page struct {
	host         Host
	connAdvanced bool
}

func New(host Host) *Page { return &Page{host: host} }

// Left retains the expanded connection details.
func (p *Page) Left() {}

// Device actions retain their original handlers and confirmation dialogs.
func (a *Page) View(c *ui.Context, snapshot appstate.Snapshot, hasCloud, signedIn bool) {
	p := kit.Colors(c.Theme().Dark)
	if hasCloud {
		a.host.Account(c)
	} else {
		a.host.Section(c, locales.DevicesAccountTitle(), "", func() { a.host.Info(c, locales.DevicesAccount(), locales.DevicesNoAccountService(), false) })
	}
	// Three blocks, each fact once (
	// 「哪些可以合并展示」): Heya 账号, 我的设备 (the main Mac on top), 这台的连接.
	// Signed out there is no devices list, so this Mac's name gets a row.
	if signedIn {
		a.host.AccountDevices(c, snapshot.Standby)
	} else {
		a.host.Section(c, locales.DevicesMyDevices(), locales.DevicesAddPhoneHint(), func() {
			if !snapshot.Standby.Missing {
				a.host.MainMac(c, snapshot.Standby, true)
				kit.NavRule(c)
			}
			a.host.Info(c, locales.DevicesThisMac(), kit.Fallback(snapshot.DeviceName, locales.DevicesThisMac()), false)
		})
	}
	a.host.OtherComputers(c) // 别的电脑, none listed none shown
	// 地址 and 指纹 only matter when troubleshooting or pairing, so they sit
	// folded under 高级; 解除配对 is the
	// connection row's ⋯ last item, red.
	kit.SettingsSection(c, locales.DevicesConnection(), "", nil, func() {
		ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
				ui.Text(c, locales.DevicesStatus()).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
				ui.Text(c, locales.SettingsConnectionStatusNote()).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			})
			a.host.Status(c, snapshot.Connection.Label(), connectionState(snapshot))
			chip, open := a.host.ConnectionMenu(c, "connection", locales.SettingsMenuConnection())
			kit.ChipMenu(c, chip, open, func() {
				if kit.SettingsMenuAction(c, locales.DevicesAdvanced(), locales.DevicesAdvanced()) {
					*open = false
					a.connAdvanced = true
				}
				if kit.SettingsMenuDanger(c, locales.DevicesUnpair(), locales.DevicesUnpair()) {
					*open = false
					a.host.Unpair()
				}
			})
		})
		kit.NavRule(c)
		a.connAdvancedRows(c, snapshot)
	})
}

// connectionState tells the row's status word how the connection is.
func connectionState(snapshot appstate.Snapshot) string {
	if snapshot.Connection == appstate.Connected {
		return "ok"
	}
	return "missing"
}

// connAdvancedRows is 高级: a row that folds and unfolds the relay choice,
// the address this Mac's Heya connects to and its pairing fingerprint.
func (a *Page) connAdvancedRows(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	if ui.ButtonBase(c).Label(locales.DevicesAdvanced()).FillWidth().Children(func() {
		ui.Row(c).Padding(10, 14).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Column(c).Gap(3).Grow(1).Children(func() {
				ui.Text(c, locales.DevicesAdvanced()).FontSize(kit.FontBody).TextColor(p.InkStrong)
				ui.Text(c, locales.SettingsAdvancedNote()).FontSize(kit.FontCaption).TextColor(p.Ink2)
			})
			chevron := "›"
			if a.connAdvanced {
				chevron = "⌄"
			}
			ui.Text(c, chevron).FontSize(kit.FontBody).TextColor(p.Ink3)
		})
	}).Clicked() {
		a.connAdvanced = !a.connAdvanced
	}
	if !a.connAdvanced {
		return
	}
	if snapshot.RelayKnown {
		kit.NavRule(c)
		a.host.Route(c, snapshot)
	}
	kit.NavRule(c)
	a.host.Info(c, locales.DevicesAddress(), kit.Fallback(snapshot.BaseURL, locales.DevicesDisconnected()), true)
	if snapshot.Fingerprint != "" {
		kit.NavRule(c)
		a.host.Info(c, locales.DevicesFingerprint(), snapshot.Fingerprint, true)
	}
	ui.Text(c, locales.DevicesConnectionHelp()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty().Padding(0, 14, 10, 14)
}
