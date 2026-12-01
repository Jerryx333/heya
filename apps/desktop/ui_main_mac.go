package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// mainMacRows is the main Mac inside 设置 → 设备 → 我的设备 (// 「把这个加到设置页吧，也方便看谁现在是主机」; one row since): which Mac
// runs heya, and handing that over or taking it. It reads the local heya-standby
// script, so it still works while heya is down. refresh is false when the
// devices list below carries the page's one 刷新.
func (a *App) mainMacRows(c *ui.Context, view appstate.StandbyView, refresh bool) {
	p := kit.Colors(c.Theme().Dark)
	status := view.Status
	if status == nil {
		infoRow(c, locales.MainMacCurrentHost(), locales.CommonLoading(), false)
		return
	}
	ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Column(c).Gap(3).Grow(1).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, locales.MainMacCurrentHost()).FontSize(kit.FontBody).TextColor(p.Ink2)
				ui.Text(c, mainWord(*status)).FontSize(kit.FontBody).TextColor(p.InkStrong)
			})
			text := locales.MainMacPeerUnavailable(status.Peer)
			switch {
			case view.Switching:
				text = locales.MainMacSwitchingHost()
			case !status.ThisRuns:
				text = locales.MainMacTakeOverNote(status.Peer)
			case status.PeerReachable:
				text = locales.MainMacHostNote()
			}
			ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			if status.SyncedAt != "" {
				ui.Text(c, locales.MainMacSynced(status.Peer, status.SyncedAt)).FontSize(kit.FontCaption).TextColor(p.Ink3)
			}
		})
		switch {
		case view.Switching:
			a.spinner(c)
		case !status.ThisRuns:
			if kit.PrimaryButton(c, locales.MainMacMakeHost()).Clicked() {
				a.confirmMakeMain(*status)
			}
		case status.PeerReachable:
			if kit.OutlineButton(c, locales.MainMacHandTo(status.Peer)).Clicked() {
				a.confirmHandOver(*status)
			}
		}
		if refresh && !view.Switching && kit.OutlineButton(c, locales.MainMacRefresh()).Clicked() {
			ctx := a.context()
			a.run(func() { a.state.RefreshStandby(ctx) })
		}
	})
	if view.Result != "" {
		kit.NavRule(c)
		color := p.Ink
		if view.Failed {
			color = p.Danger
		}
		ui.Text(c, view.Result).FontSize(kit.FontBody).TextColor(color).LineHeight(1.4).Pretty().Selectable().Padding(10, 14)
	}
}

func mainWord(s appstate.Standby) string {
	if s.ThisRuns {
		return locales.MainMacThisHost(s.This)
	}
	if s.Main != "" {
		return s.Main
	}
	if !s.PeerReachable {
		return locales.MainMacNeitherReachable(s.Peer)
	}
	return locales.MainMacNeitherHost()
}

// makeMainDetail says what the switch does, which depends on the other Mac.
func makeMainDetail(s appstate.Standby) string {
	if s.PeerRuns {
		return locales.MainMacPeerReturns(s.Peer)
	}
	if s.SyncedAt != "" {
		return locales.MainMacMakeHostSynced(s.Peer, s.SyncedAt)
	}
	return locales.MainMacMakeHostLatest(s.Peer)
}

func (a *App) confirmMakeMain(s appstate.Standby) {
	ctx := a.context()
	a.run(func() {
		if !a.askText(func() kit.Question {
			return kit.Question{Title: locales.MainMacMakeHost(), Message: locales.MainMacMakeHostQuestion(s.This), Detail: makeMainDetail(s), Yes: locales.MainMacSwitch()}
		}) {
			return
		}
		a.state.MakeMain(ctx)
	})
}

func (a *App) confirmHandOver(s appstate.Standby) {
	ctx := a.context()
	a.run(func() {
		if !a.askText(func() kit.Question {
			return kit.Question{Title: locales.MainMacHandOverTitle(), Message: locales.MainMacHandOverQuestion(s.Peer), Detail: locales.MainMacHandOverDetail(s.Peer), Yes: locales.MainMacHandOver()}
		}) {
			return
		}
		a.state.HandOver(ctx)
	})
}

// xhzPoolSection is on Settings → AI under the 小浣熊 source (first on Macs):
// where the 小浣熊 account pool runs. The Mac it lives on shows only that; the
// other one can run its own copy of the accounts while that Mac is down, and
// go back afterwards. Nothing when this Mac has no xhz-pool script.
func (a *App) xhzPoolSection(c *ui.Context, view appstate.XhzPoolView) {
	p := kit.Colors(c.Theme().Dark)
	status := view.Status
	if status == nil {
		return
	}
	note := locales.MainMacPoolRemoteNote(status.Host)
	if status.Mode == "home" {
		note = locales.MainMacPoolHomeNote()
	}
	seatSection(c, locales.MainMacPoolTitle(), note, func() {
		infoRow(c, locales.MainMacPool(), xhzPoolWord(*status), false)
		kit.NavRule(c)
		health := locales.MainMacAvailable()
		if !status.Healthy {
			health = locales.MainMacUnreachable()
		}
		infoRow(c, locales.MainMacStatus(), health, false)
		if status.Mode != "home" {
			kit.NavRule(c)
			copied := locales.MainMacAccounts(status.Accounts)
			if status.SyncedAt != "" {
				copied = locales.MainMacAccountsCopied(status.Accounts, status.SyncedAt, status.Host)
			}
			infoRow(c, locales.MainMacLocalCopy(), copied, false)
		}
	})
	if status.Mode == "home" {
		return
	}
	ui.Column(c).Gap(8).FillWidth().Children(func() {
		kit.NavGroup(c, func() {
			ui.Row(c).Padding(12, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
				text, label, mode := locales.MainMacPoolUsingRemote(status.Host), locales.MainMacUseThisMac(), "local"
				if status.Mode == "local" {
					text, label, mode = locales.MainMacPoolUsingLocal(status.Host), locales.MainMacSwitchBackHost(status.Host), "remote"
				}
				if view.Switching {
					text = locales.MainMacSwitchingPool()
				}
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty().Grow(1)
				switch {
				case view.Switching:
					a.spinner(c)
				case mode == "local":
					if kit.OutlineButton(c, label).Clicked() {
						a.confirmXhzPool(*status, mode)
					}
				default:
					if kit.PrimaryButton(c, label).Clicked() {
						a.confirmXhzPool(*status, mode)
					}
				}
				if !view.Switching && kit.OutlineButton(c, locales.MainMacRefresh()).Label(locales.MainMacRefreshPool()).Clicked() {
					ctx := a.context()
					a.run(func() { a.state.RefreshXhzPool(ctx) })
				}
			})
			if view.Result != "" {
				kit.NavRule(c)
				ui.Column(c).FillWidth().Padding(10, 14).Children(func() { kit.ErrorRow(c, view.Result) })
			}
		})
	})
}

func xhzPoolWord(s appstate.XhzPool) string {
	switch s.Mode {
	case "home":
		return locales.MainMacPoolHome()
	case "local":
		return locales.MainMacPoolLocal()
	case "remote":
		return locales.MainMacPoolTunnel(s.Host)
	}
	return locales.MainMacPoolUnused()
}

func (a *App) confirmXhzPool(s appstate.XhzPool, mode string) {
	ctx := a.context()
	a.run(func() {
		if !a.askText(func() kit.Question {
			title, message, detail, ok := locales.MainMacUseThisMac(), locales.MainMacUseLocalQuestion(), locales.MainMacUseLocalDetail(s.Host), locales.MainMacUseLocal()
			if mode == "remote" {
				title, message, detail, ok = locales.MainMacSwitchBackHost(s.Host), locales.MainMacSwitchBackQuestion(s.Host), locales.MainMacSwitchBackDetail(s.Host), locales.MainMacSwitchBack()
			}
			return kit.Question{Title: title, Message: message, Detail: detail, Yes: ok}
		}) {
			return
		}
		a.state.SwitchXhzPool(ctx, mode)
	})
}
