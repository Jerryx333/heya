package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// lockedView: heya stopped working without its Heya account. Removed from the
// account (switched off, or this Mac removed), signing in again is the way back; offline
// for three days, it comes back by itself once a server answers. Never joined (a new
// install), Heya has it join the account it is signed in to, which is what lets it work.
func (a *App) lockedView(c *ui.Context, snapshot appstate.Snapshot) {
	switch snapshot.Note {
	case "unjoined":
		a.lockedJoin(c)
	case "offline": // comes back by itself: no button (统一规范版 第 12 屏)
		a.statusCard(c, kit.IconUnlinked, false, locales.LockedOfflineTitle(), locales.LockedOfflineNote(), func() {
			a.waitLine(c, locales.PairingConnecting())
		})
	default:
		a.statusCard(c, kit.IconLock, true, locales.LockedRemovedTitle(), locales.LockedRemovedNote(), func() {
			if kit.PrimaryButton(c, locales.LockedSignInAgain()).Clicked() {
				a.signOut()
			}
		})
	}
}

// lockedTick is cloudTick while heya is locked: a new sign-in brings heya back in; otherwise
// the account is read every half minute, so a Mac removed from it (or a switched-off
// account) goes to the sign-in page within a minute.
func (a *App) lockedTick(snapshot appstate.Snapshot, now time.Time) bool {
	cs := a.cloud
	if snapshot.Connection != appstate.Locked {
		return false
	}
	// Signed in again (or the account switched back on): heya joins again, which is what
	// lifts its lock (codex-sol).
	// Never joined: a session that says joined is stale (heya was set up again), so it joins.
	if (!cs.session.Joined || snapshot.Note == "unjoined") && !cs.joinStop && !cs.joining && now.Sub(cs.joinTry) > 10*time.Second {
		a.joinHeya()
	}
	if now.Sub(cs.checkedAt) > 30*time.Second && !cs.loading {
		cs.checkedAt = now
		a.refreshCloud()
	}
	return true
}

// lockedJoin: this Mac's heya is joining the account; in another account it waits for them.
func (a *App) lockedJoin(c *ui.Context) {
	cs := a.cloud
	if cs == nil || cs.joinErr == "" {
		a.statusCard(c, kit.IconComputer, false, locales.LockedJoining(), "", func() {
			a.waitLine(c, locales.LockedJoiningNote())
		})
		return
	}
	a.statusCard(c, kit.IconComputer, true, locales.LockedJoining(), "", func() {
		kit.ErrorRow(c, cs.joinErr)
		ui.Row(c).Gap(10).Children(func() {
			if kit.OutlineButton(c, locales.LockedSignOut()).Clicked() {
				a.signOut()
			}
			if cs.joinStop && kit.PrimaryButton(c, locales.CommonRetry()).Clicked() {
				a.joinHeya()
			}
		})
	})
}
