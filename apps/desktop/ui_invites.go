package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// invitesSection is 激活码 at the top of 所有用户: who the code is
// for and 生成激活码; the codes made this run, to copy; then every invite
// made, used or not.
func (a *App) invitesSection(c *ui.Context) {
	if a.cloud == nil || a.cloud.session == nil {
		return
	}
	v := a.invitesFor()
	if !v.checked && !v.loading && v.err == "" {
		a.refreshInvites() // the first look, or signed in to another account
	}
	if v.checked && !v.admin {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	seatSection(c, locales.CloudInvitesTitle(), locales.CloudInvitesNote(inviteDays), func() {
		ui.Row(c).Padding(10, 14).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			field := kit.FieldInput(c, &v.forWhom, locales.CloudInvitesForHint()).Label(locales.CloudInvitesForHint()).Grow(1)
			if v.making {
				a.spinner(c)
			}
			if kit.PrimaryButton(c, locales.CloudInvitesMake()).Disabled(v.making || !v.admin).Clicked() || field.Submitted() && v.admin {
				a.makeInvite()
			}
		})
		for _, m := range v.made {
			kit.NavRule(c)
			ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Column(c).Gap(3).Grow(1).Children(func() {
					ui.Text(c, m.code).FontSize(kit.FontSection).Bold().Font("monospace").TextColor(p.InkStrong).Selectable()
					line := locales.CloudInvitesMadeLine(fmtDay(m.expires))
					if m.forWhom != "" {
						line = locales.CloudInvitesMadeFor(m.forWhom, fmtDay(m.expires))
					}
					ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
				label := locales.CloudInvitesCopy()
				if v.copied == m.code {
					label = locales.CloudInvitesCopied()
				}
				if kit.OutlineButton(c, label).Clicked() {
					a.copyInvite(m.code)
				}
			})
		}
		if len(v.made) > 0 {
			ui.Text(c, locales.CloudInvitesOnce()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty().Padding(0, 14, 10, 14)
		}
	})
	if v.err != "" {
		var end func()
		if !v.checked { // nothing read yet: 重试 at the row's end
			end = func() {
				if kit.OutlineButton(c, locales.CommonRetry()).Disabled(v.loading).Clicked() {
					a.refreshInvites()
				}
			}
		}
		kit.ErrorRowWith(c, sayM1Text(v.err), "", end)
	}
	a.invitesList(c)
}

// invitesList is every invite made: who for, and used by whom or until when.
func (a *App) invitesList(c *ui.Context) {
	v := &a.invites
	p := kit.Colors(c.Theme().Dark)
	switch {
	case !v.checked && v.err != "":
		return // 重试 is in the red row above
	case !v.checked:
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			a.spinner(c)
			ui.Text(c, locales.CloudInvitesLoading()).FontSize(kit.FontBody).TextColor(p.Ink2)
		})
		return
	case len(v.list) == 0:
		return
	}
	now := a.now()
	kit.NavGroup(c, func() {
		for i, inv := range v.list {
			if i > 0 {
				kit.NavRule(c)
			}
			expires := time.Unix(inv.Expires, 0)
			var state string
			color := p.Ink2
			switch {
			case inv.UsedBy != "":
				who := a.cloudUsers.AccountName(inv.UsedBy)
				state = locales.CloudInvitesUsed(kit.Fallback(who, locales.CloudInvitesSomeone()), fmtDay(time.UnixMilli(inv.UsedAt)))
				color = p.Ink
			case now.After(expires):
				state, color = locales.CloudInvitesExpired(fmtDay(expires)), p.Ink3
			default:
				state = locales.CloudInvitesUnused(fmtDay(expires))
			}
			ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Column(c).Gap(3).Grow(1).Children(func() {
					ui.Text(c, kit.Fallback(inv.Note, locales.CloudInvitesNoNote())).FontSize(kit.FontBody).TextColor(p.InkStrong).Selectable()
					ui.Text(c, locales.CloudInvitesMadeOn(fmtDay(time.UnixMilli(inv.Added)))).FontSize(kit.FontCaption).TextColor(p.Ink3)
				})
				ui.Text(c, state).FontSize(kit.FontBody).TextColor(color).Selectable()
			})
		}
	})
}

// fmtDay: 「11-26」, as the rest of 所有用户 writes days.
func fmtDay(t time.Time) string { return t.Local().Format("01-02") }
