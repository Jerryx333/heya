package main

import (
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/ui/kit"
)

// The account card's 登录方式 and the question before two accounts become
// one. Logic in cloud_link.go.

func loginKindName(kind string) string {
	switch kind {
	case "github":
		return locales.CloudGitHubName()
	case "google":
		return locales.CloudGoogleName()
	case "phone":
		return locales.CloudPhoneName()
	}
	return locales.CloudEmailName()
}

// accountLogins: the account's sign-in methods; an older node without
// logins gives them by their shape.
func accountLogins(acct cloud.Account) []cloud.LoginMethod {
	if len(acct.Logins) > 0 {
		return acct.Logins
	}
	var out []cloud.LoginMethod
	for _, id := range acct.Identities {
		m := cloud.LoginMethod{Kind: "email", Display: id}
		for _, k := range []string{"github", "google"} {
			if strings.HasPrefix(id, k+": ") {
				m = cloud.LoginMethod{Kind: k, Display: strings.TrimPrefix(id, k+": ")}
			}
		}
		if m.Kind == "email" && !strings.Contains(id, "@") {
			m.Kind = "phone"
		}
		out = append(out, m)
	}
	return out
}

// cloudLogins lists how the account signs in and adds another way.
func (a *App) cloudLogins(c *ui.Context) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Padding(10, 14).Gap(8).FillWidth().Children(func() {
		ui.Text(c, locales.CloudLoginsTitle()).FontSize(kit.FontBody).TextColor(p.Ink2)
		have := map[string]bool{}
		for _, m := range accountLogins(cs.account) {
			have[m.Kind] = true
			display := m.Display
			for _, k := range []string{"github: ", "google: "} {
				display = strings.TrimPrefix(display, k)
			}
			ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Text(c, loginKindName(m.Kind)).FontSize(kit.FontBody).TextColor(p.Ink).Width(80)
				ui.Text(c, display).FontSize(kit.FontBody).TextColor(p.Ink2).Grow(1).Selectable()
			})
		}
		ui.Text(c, locales.CloudLoginsDetail()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		if l := cs.link; l != nil {
			a.cloudLinkForm(c, l)
			return
		}
		if cs.suggestEmail != "" {
			// GitHub's address is never added by itself: only offered.
			ui.Text(c, locales.CloudSuggestEmail(cs.suggestEmail)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty().Selectable()
			ui.Row(c).Gap(10).Children(func() {
				if kit.PrimaryButton(c, locales.CloudSuggestEmailAdd()).Clicked() {
					a.addSuggestedEmail()
				}
				if kit.OutlineButton(c, locales.CloudSuggestEmailLater()).Clicked() {
					cs.suggestEmail = ""
				}
			})
		}
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			for _, kind := range []string{"github", "google", "email"} {
				if kind != "email" && have[kind] {
					continue // one GitHub, one Google per account
				}
				label := map[string]string{"github": locales.CloudAddGitHub(), "google": locales.CloudAddGoogle(), "email": locales.CloudAddEmail()}[kind]
				if kit.OutlineButton(c, label).Clicked() {
					a.startLink(kind, c.Services().OpenURL)
				}
			}
		})
	})
}

// cloudLinkForm: the address and its code, or the browser open.
func (a *App) cloudLinkForm(c *ui.Context, l *cloudLink) {
	p := kit.Colors(c.Theme().Dark)
	switch {
	case l.kind != "email":
		ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
			if l.busy || l.flow != nil {
				a.spinner(c)
			}
			if l.flow != nil {
				ui.Text(c, locales.CloudLinkBrowserOpened(loginKindName(l.kind))).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty().Grow(1)
			}
		})
		ui.Row(c).Gap(10).Children(func() {
			if l.flow != nil && kit.OutlineButton(c, locales.CloudReopen()).Disabled(l.busy).Clicked() {
				c.OpenURL(l.flow.URL)
			}
			if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
				a.cancelLink()
			}
		})
	case l.flow == nil:
		ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			field := kit.FieldInput(c, &l.email, locales.CloudEmail()).Grow(1).Label(locales.CloudEmail())
			if kit.PrimaryButton(c, locales.CloudSendCode()).Disabled(l.busy).Clicked() || field.Submitted() {
				a.linkSendCode()
			}
			if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
				a.cancelLink()
			}
		})
	default:
		flow := *l.flow
		ui.Text(c, locales.CloudCodeSent(flow.To)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty()
		ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			field := kit.FieldInput(c, &l.code, locales.CloudCodeHint()).Width(160).Label(locales.CloudCode()).FontSize(kit.FontEmphasis)
			if kit.PrimaryButton(c, locales.CloudLinkConfirm()).Disabled(l.busy).Clicked() || field.Submitted() {
				a.linkFinishCode()
			}
			if l.busy {
				a.spinner(c)
			}
			if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
				a.cancelLink()
			}
		})
	}
	if l.err != "" {
		problemLine(c, sayM1Text(l.err), cloudFieldProblem(l.err))
	}
}

// cloudMergeModal asks before two accounts become one. Closing it is no.
func (a *App) cloudMergeModal(c *ui.Context) {
	cs := a.cloud
	if cs == nil || cs.merge == nil {
		return
	}
	o := *cs.merge
	p := kit.Colors(c.Theme().Dark)
	answered, yes := false, false
	kit.ThemedDialog(c, &cs.mergeOpen, func(panel ui.Element) {
		panel.Label(locales.CloudMergeTitle())
		ui.Column(c).Width(420).Gap(10).Children(func() {
			ui.Text(c, locales.CloudMergeTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.CloudMergeQuestion(strings.Join(o.Identities, locales.CommonListSeparator()))).
				FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty().Selectable()
			if len(o.Devices) > 0 {
				var names []string
				for _, d := range o.Devices {
					names = append(names, d.Name)
				}
				ui.Text(c, locales.CloudMergeDevices(strings.Join(names, locales.CommonListSeparator()))).
					FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty().Selectable()
			}
			ui.Text(c, locales.CloudMergeDetail()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			codeStep := o.CodeTo != "" && cs.mergeSentTo != ""
			switch {
			case codeStep:
				ui.Text(c, locales.CloudMergeCodeSent(cs.mergeSentTo)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty().Selectable()
				ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
					field := kit.FieldInput(c, &cs.mergeCode, locales.CloudCodeHint()).Width(160).Label(locales.CloudCode()).FontSize(kit.FontEmphasis)
					if field.Submitted() {
						answered, yes = true, true
					}
					if kit.CompactOutlineButton(c, locales.CloudResend()).Disabled(cs.mergeBusy).Clicked() {
						a.resendMergeCode()
					}
				})
			case o.CodeTo != "":
				ui.Text(c, locales.CloudMergeCodeNeeded(o.CodeTo)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty().Selectable()
			}
			if cs.mergeErr != "" {
				problemLine(c, sayM1Text(cs.mergeErr), cloudFieldProblem(cs.mergeErr))
			}
			ui.Row(c).Gap(8).Justify(ui.End).AlignItems(ui.Center).Children(func() {
				if cs.mergeBusy {
					a.spinner(c)
				}
				if kit.OutlineButton(c, locales.CloudMergeNo()).Disabled(cs.mergeBusy).Clicked() {
					answered = true
				}
				// 合并 on both steps: the first sends the code, the second merges
				// ( 细节普查 第 5 批: 合并 / 确认合并 for one act).
				if kit.PrimaryButton(c, locales.CloudMergeYes()).Disabled(cs.mergeBusy).Clicked() {
					answered, yes = true, true
				}
			})
		})
	})
	if answered {
		a.answerMerge(yes)
	} else if !cs.mergeOpen && !cs.mergeBusy {
		a.answerMerge(false)
	}
}

// cloudFieldProblem is whether a sign-in failure is about what was typed (an
// email or a code not well formed): red words under the field, not a red
// row; a request that failed is a red row.
func cloudFieldProblem(err string) bool {
	return err == keepM1Text("cloudAccountInvalidEmail", nil) || err == keepM1Text("cloudAccountInvalidCode", nil)
}
