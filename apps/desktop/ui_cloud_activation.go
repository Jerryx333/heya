package main

import (
	"net/mail"
	"net/url"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

func (a *App) cloudActivationSection(c *ui.Context) {
	cs := a.cloud
	if a.trialExpired() {
		a.cloudActivationBanner(c)
		return
	}
	if cs.account.IsActivated() {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(8).Padding(10, 14).FillWidth().Children(func() {
		if trial := cs.account.Trial; trial != nil && trial.EndsAt != nil {
			left := time.Unix(*trial.EndsAt, 0).Sub(a.now())
			label := locales.CloudTrialHours(int((left + time.Hour - 1) / time.Hour))
			if left >= 24*time.Hour {
				label = locales.CloudTrialDays(int(left / (24 * time.Hour)))
			}
			ui.Text(c, label).TextColor(p.InkStrong)
		}
		if cs.activation.open {
			a.cloudActivationForm(c)
		} else if kit.OutlineButton(c, locales.CloudActivationEntry()).Clicked() {
			cs.activation.open = true
		}
	})
}

func (a *App) cloudActivationPage(c *ui.Context) {
	kit.UsePalette(c)
	a.firstCard(c, false, func() {
		firstTitle(c, locales.CloudTrialEnded())
		a.cloudActivationContact(c)
		a.cloudActivationForm(c)
		if kit.OutlineButton(c, locales.CloudSignOut()).Clicked() {
			a.signOut()
		}
		if a.cloud.note != "" {
			firstNote(c, sayM1Text(a.cloud.note))
		}
	})
}

func (a *App) cloudActivationBanner(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(8).Padding(10, 14).FillWidth().Background(p.Card2).Children(func() {
		ui.Text(c, locales.CloudTrialEnded()).Bold().TextColor(p.InkStrong).Pretty()
		a.cloudActivationContact(c)
		a.cloudActivationForm(c)
	})
}

func (a *App) cloudActivationContact(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	email := strings.TrimSpace(a.cloud.account.ContactEmail)
	address, err := mail.ParseAddress(email)
	if err == nil && address.Address == email {
		before, after, _ := strings.Cut(locales.CloudTrialEmail(email), email)
		ui.Row(c).Gap(6).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Text(c, strings.TrimSpace(before)).TextColor(p.Ink).Shrink(1).Pretty()
			if kit.OutlineButton(c, email).Shrink(1).Clicked() {
				c.OpenURL("mailto:" + url.PathEscape(email))
			}
			ui.Text(c, strings.TrimSpace(after)).TextColor(p.Ink).Shrink(1).Pretty()
		})
	} else {
		ui.Text(c, locales.CloudTrialContactAdmin()).TextColor(p.Ink).Pretty()
	}
}

func (a *App) cloudActivationForm(c *ui.Context) {
	v := &a.cloud.activation
	ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
		field := kit.FieldInput(c, &v.code, locales.CloudActivationEntry()).Label(locales.CloudActivationEntry()).Grow(1)
		if kit.PrimaryButton(c, locales.CloudActivate()).Disabled(v.busy || strings.TrimSpace(v.code) == "").Clicked() || field.Submitted() {
			a.activateCloud()
		}
	})
	if v.err != "" {
		kit.ErrorRow(c, v.err)
	}
}
