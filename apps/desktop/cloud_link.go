package main

import (
	"context"
	"strings"
	"time"

	"heya/apps/desktop/internal/cloud"
)

// Another way to sign in, and two accounts made one (：Mac 和
// iPhone 用不同方式登录要进同一个账号). The account page adds an email, GitHub
// or Google; when what was proved is another Heya account, or a GitHub/Google
// sign-in vouches for an address another account signs in with, Heya asks
// whether to make the two one. Saying yes is the only way they merge; when
// only GitHub's address tied the two, yes also takes a code mailed to that
// address (: GitHub's "verified" may be a former owner's). GitHub's
// address on no account is only suggested, added by its email code.

// cloudLink is a sign-in method being added on the account page.
type cloudLink struct {
	kind        string // email, github, google
	email, code string
	flow        *cloud.Flow
	sentAt      time.Time
	busy        bool
	err         string
}

// startLink begins adding kind. An email first asks for the address; GitHub
// and Google open the browser, which comes back to heya://login (oauthURL).
func (a *App) startLink(kind string, open func(string)) {
	cs := a.cloud
	if cs == nil || cs.session == nil {
		return
	}
	cs.note = ""
	cs.link = &cloudLink{kind: kind}
	if kind == "email" {
		return
	}
	a.linkCall(func(ctx context.Context, signer cloud.Signer, l *cloudLink) func() {
		flow, err := cs.client.LinkOAuthStart(ctx, signer, kind)
		return func() {
			if err != nil {
				l.err = cloud.Describe(err)
				return
			}
			l.flow = &flow
			open(flow.URL)
		}
	})
}

// linkSendCode mails the code to the address being added.
func (a *App) linkSendCode() {
	l := a.cloud.link
	if l == nil {
		return
	}
	email := strings.TrimSpace(l.email)
	if !strings.Contains(email, "@") || strings.ContainsAny(email, " \t") {
		l.err = keepM1Text("cloudAccountInvalidEmail", nil)
		return
	}
	a.linkCall(func(ctx context.Context, signer cloud.Signer, l *cloudLink) func() {
		flow, err := a.cloud.client.LinkCodeStart(ctx, signer, email)
		return func() {
			if err != nil {
				l.err = cloud.Describe(err)
				return
			}
			l.flow, l.code, l.sentAt = &flow, "", a.now()
		}
	})
}

// linkFinishCode adds the address with the code mailed to it.
func (a *App) linkFinishCode() {
	l := a.cloud.link
	if l == nil || l.flow == nil {
		return
	}
	code := strings.TrimSpace(l.code)
	if len(code) != 6 {
		l.err = keepM1Text("cloudAccountInvalidCode", nil)
		return
	}
	flow := *l.flow
	a.linkCall(func(ctx context.Context, signer cloud.Signer, l *cloudLink) func() {
		linked, err := a.cloud.client.LinkCodeFinish(ctx, signer, flow, code)
		return func() { a.linkDone(linked, err) }
	})
}

// linkOAuthResult is heya://login?r=… while GitHub or Google is being added.
func (a *App) linkOAuthResult(raw string) {
	l := a.cloud.link
	result, err := cloud.OAuthResult(raw)
	if cloud.Code(err) != "" {
		l.err, l.flow = cloud.Describe(err), nil
		return
	}
	if err != nil {
		return // not a link of this flow: the wait goes on
	}
	flow := *l.flow
	a.linkCall(func(ctx context.Context, signer cloud.Signer, l *cloudLink) func() {
		linked, err := a.cloud.client.LinkOAuthFinish(ctx, signer, flow, result)
		return func() { a.linkDone(linked, err) }
	})
	if a.desktop {
		a.openMain()
	}
}

// linkCall runs work off the UI thread for the link under way; what it
// returns runs on the UI thread, unless the link was cancelled meanwhile.
func (a *App) linkCall(work func(context.Context, cloud.Signer, *cloudLink) func()) {
	cs := a.cloud
	l := cs.link
	signer, err := cs.session.Signer()
	if err != nil {
		l.err = cloud.Describe(err)
		return
	}
	l.busy, l.err = true, ""
	ctx := a.context()
	a.run(func() {
		done := work(ctx, signer, l)
		a.uiUpdate(func() {
			l.busy = false
			if cs.link == l {
				done()
			}
		})
		a.stateChanged()
	})
}

// linkDone: added, or the other account to merge with.
func (a *App) linkDone(linked cloud.Linked, err error) {
	cs := a.cloud
	if err != nil {
		cs.link.err = cloud.Describe(err)
		return
	}
	cs.link = nil
	cs.suggestEmail = linked.SuggestEmail
	if linked.Merge != nil {
		a.offerMerge(linked.Merge)
		if !linked.Linked {
			return
		}
	}
	cs.note = keepM1Text("cloudLinkAdded", nil)
	a.refreshCloud()
}

// offerMerge opens the question for a fresh offer.
func (a *App) offerMerge(o *cloud.MergeOffer) {
	cs := a.cloud
	cs.merge, cs.mergeOpen, cs.mergeErr, cs.mergeSentTo, cs.mergeCode = o, true, "", "", ""
}

// addSuggestedEmail adds GitHub's address by mailing it a code, as 添加邮箱 does.
func (a *App) addSuggestedEmail() {
	cs := a.cloud
	if cs == nil || cs.session == nil || cs.suggestEmail == "" {
		return
	}
	email := cs.suggestEmail
	cs.suggestEmail, cs.note = "", ""
	cs.link = &cloudLink{kind: "email", email: email}
	a.linkSendCode()
}

// cancelLink drops the method being added.
func (a *App) cancelLink() { a.cloud.link = nil }

// answerMerge: yes makes the two accounts one; no leaves both as they are.
// An offer with CodeTo takes yes twice: the first mails the code, the second
// brings it.
func (a *App) answerMerge(yes bool) {
	cs := a.cloud
	if cs == nil || cs.merge == nil || cs.mergeBusy {
		return
	}
	offer := *cs.merge
	if !yes || cs.session == nil {
		cs.merge, cs.mergeOpen, cs.mergeErr, cs.mergeSentTo, cs.mergeCode = nil, false, "", "", ""
		return
	}
	code := ""
	if offer.CodeTo != "" && cs.mergeSentTo != "" {
		code = strings.TrimSpace(cs.mergeCode)
		if len(code) != 6 {
			cs.mergeErr = keepM1Text("cloudAccountInvalidCode", nil)
			return
		}
	}
	a.mergeCall(offer, code)
}

// resendMergeCode mails the offer's code again.
func (a *App) resendMergeCode() {
	cs := a.cloud
	if cs == nil || cs.merge == nil || cs.mergeBusy || cs.merge.CodeTo == "" {
		return
	}
	cs.mergeCode = ""
	a.mergeCall(*cs.merge, "")
}

func (a *App) mergeCall(offer cloud.MergeOffer, code string) {
	cs := a.cloud
	signer, err := cs.session.Signer()
	if err != nil {
		cs.mergeErr = cloud.Describe(err)
		return
	}
	cs.mergeBusy, cs.mergeErr = true, ""
	ctx := a.context()
	a.run(func() {
		res, err := cs.client.Merge(ctx, signer, offer, code)
		a.uiUpdate(func() {
			cs.mergeBusy = false
			if cs.merge == nil || cs.merge.Token != offer.Token {
				return // answered no meanwhile
			}
			if err != nil {
				cs.mergeErr = cloud.Describe(err)
				if cloud.Code(err) == "flow-gone" {
					// The offer is gone on the node: drop it, as the iPhone does, and say why.
					cs.merge, cs.mergeOpen, cs.mergeSentTo, cs.mergeCode = nil, false, "", ""
					cs.note = keepM1Text("cloudMergeExpired", nil)
				}
				return
			}
			if res.Account == "" { // the code is on its way
				cs.mergeSentTo = res.CodeTo
				return
			}
			cs.merge, cs.mergeOpen, cs.mergeSentTo, cs.mergeCode = nil, false, "", ""
			if cs.session != nil && cs.session.Device == signer.Device {
				cs.session.Account = res.Account
				_ = cloud.SaveSession(cs.blob, *cs.session)
			}
			cs.note = keepM1Text("cloudMerged", nil)
			a.refreshCloud()
		})
		a.stateChanged()
	})
}
