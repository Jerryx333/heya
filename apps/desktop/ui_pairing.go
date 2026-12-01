package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// pairingView is the window while this Mac's Heya pairs with heya: the status
// card the locked page uses ( 第 5 批, 统一规范版 第 12 屏), turning while
// it pairs, else why not and the one way out.
func (a *App) pairingView(c *ui.Context, snapshot appstate.Snapshot) {
	pair := func() {
		ctx := a.context()
		a.run(func() { _ = a.state.AutoPair(ctx, deviceName()) })
	}
	signOut := func() {
		if a.cloud != nil && a.cloud.windows && kit.OutlineButton(c, locales.CloudSignOut()).Clicked() {
			a.signOut()
		}
	}
	switch {
	case snapshot.Connection == appstate.Revoked:
		a.statusCard(c, kit.IconLock, true, locales.PairingRevoked(), "", func() {
			if kit.PrimaryButton(c, locales.PairingReconnect()).Clicked() {
				pair()
			}
			signOut()
		})
	case snapshot.Pairing:
		a.statusCard(c, kit.IconComputer, false, "", "", func() { a.waitLine(c, locales.PairingConnecting()) })
	case snapshot.PairingError != "":
		a.statusCard(c, kit.IconUnlinked, true, locales.SetupUnreachable(), "", func() {
			kit.ErrorRow(c, snapshot.PairingError)
			if kit.PrimaryButton(c, locales.PairingRetry()).Clicked() {
				pair()
			}
			signOut()
		})
	case snapshot.Note != "":
		a.statusCard(c, kit.IconUnlinked, true, locales.SetupUnreachable(), "", func() {
			if kit.PrimaryButton(c, locales.PairingReconnect()).Clicked() {
				pair()
			}
		})
	default:
		a.statusCard(c, kit.IconComputer, false, "", "", func() { a.waitLine(c, locales.PairingConnecting()) })
	}
}
