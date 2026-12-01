package main

import (
	"strings"
	"time"

	"heya/apps/desktop/internal/cloud"
)

// 邀请码: on the
// 所有用户 page, the owner makes an invite code for someone and sees which
// were used, by whom. This Mac's Heya signs the calls with its own account
// key; the node lets only its admins in, so on any other account the
// section never shows.
type invitesView struct {
	// account: whom the rest is about; signed in to another, it starts over.
	account string
	checked bool // the node answered once whether this account may
	admin   bool
	loading bool
	// again: a code was made while a read was out; that read may predate it,
	// so its list is dropped and the invites read once more.
	again   bool
	list    []cloud.Invite
	err     string
	forWhom string // the field: who the next code is for
	making  bool
	// made: codes made this run, newest first. The node keeps only their
	// hash, so this is the one place the code itself can be seen again.
	made   []madeInvite
	copied string // the code last copied
}

type madeInvite struct {
	code, forWhom string
	expires       time.Time
}

// inviteDays is how long a code made here lasts: the node's own default.
const inviteDays = 14

// invitesFor is the view for the account signed in now: another account's
// answer, list and codes are dropped (a read still out for it is ignored).
func (a *App) invitesFor() *invitesView {
	v := &a.invites
	if now := a.invitesAccount(); v.account != now {
		*v = invitesView{account: now}
	}
	return v
}

// invitesAccount is the account signed in now, "" signed out. An answer for
// any other is dropped: nothing of one account's reaches the next, not even
// the clipboard (codex-sol).
func (a *App) invitesAccount() string {
	if cs := a.cloud; cs != nil && cs.session != nil {
		return cs.session.Account
	}
	return ""
}

// invitesStale: the view was started over, or another account is signed in
// (then the view starts over too, so nothing waits for the dropped answer).
func (a *App) invitesStale(v *invitesView, account string) bool {
	if v.account != account {
		return true
	}
	if now := a.invitesAccount(); now != account {
		*v = invitesView{account: now}
		return true
	}
	return false
}

// invitesForbidden: the node does not count this account an admin (any more).
func (v *invitesView) forbidden() {
	*v = invitesView{account: v.account, checked: true}
}

// refreshInvites reads the invites; refused as not an admin, the section goes.
func (a *App) refreshInvites() {
	v := a.invitesFor()
	cs := a.cloud
	if v.loading || cs == nil || cs.session == nil {
		return
	}
	account := v.account
	signer, err := cs.session.Signer()
	if err != nil {
		return
	}
	v.loading = true
	ctx := a.context()
	a.run(func() {
		list, err := cs.client.Invites(ctx, signer)
		a.uiUpdate(func() {
			if a.invitesStale(v, account) {
				return
			}
			v.loading = false
			switch {
			case cloud.Code(err) == "forbidden":
				v.forbidden()
			case v.again:
				v.again = false
				a.refreshInvites()
			case err != nil:
				v.err = keepM1Text("cloudInvitesFailed", map[string]any{"error": cloud.Describe(err)})
			default:
				v.checked, v.admin, v.list, v.err = true, true, list, ""
			}
		})
		a.stateChanged()
	})
}

// makeInvite asks the node for a code for whoever is in the field, shows it
// first and puts it on the clipboard: what the owner does next is send it.
func (a *App) makeInvite() {
	v := a.invitesFor()
	cs := a.cloud
	if v.making || cs == nil || cs.session == nil {
		return
	}
	account := v.account
	forWhom := strings.TrimSpace(v.forWhom)
	if len([]rune(forWhom)) > 60 {
		v.err = keepM1Text("cloudInvitesNoteTooLong", nil)
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		v.err = keepM1Text("cloudInvitesMakeFailed", map[string]any{"error": cloud.Describe(err)})
		return
	}
	v.making, v.err = true, ""
	ctx := a.context()
	a.run(func() {
		made, err := cs.client.MakeInvite(ctx, signer, inviteDays, forWhom)
		a.uiUpdate(func() {
			if a.invitesStale(v, account) {
				return
			}
			v.making = false
			if cloud.Code(err) == "forbidden" {
				v.forbidden()
				return
			}
			if err != nil {
				v.err = keepM1Text("cloudInvitesMakeFailed", map[string]any{"error": cloud.Describe(err)})
				return
			}
			v.made = append([]madeInvite{{code: made.Code, forWhom: forWhom, expires: made.Expires}}, v.made...)
			if strings.TrimSpace(v.forWhom) == forWhom {
				v.forWhom = ""
			}
			// In the list at once; the read after it brings the node's own.
			v.list = append([]cloud.Invite{{Note: forWhom, Expires: made.Expires.Unix(), Added: a.now().UnixMilli()}}, v.list...)
			a.copyInvite(made.Code)
			v.again = v.loading
			a.refreshInvites()
		})
		a.stateChanged()
	})
}

func (a *App) copyInvite(code string) {
	a.copyText(code)
	a.invites.copied = code
}
