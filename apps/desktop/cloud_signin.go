package main

import "heya/apps/desktop/locales"

// inviteMessage: the node says invite-required both when no code came and when
// the code is wrong, used or expired; the field tells the two apart.
func inviteMessage(sent string) string {
	if sent == "" {
		return locales.CloudInviteRequired()
	}
	return locales.CloudInviteUnusable()
}

// cancelSignIn is the page's 取消 and 换个邮箱: a finish still running
// for this sign-in is ignored when it answers.
func (a *App) cancelSignIn() {
	cs := a.cloud
	cs.attempt++
	cs.flow, cs.code, cs.err, cs.busy = nil, "", "", false
	a.endCodeWait()
}
