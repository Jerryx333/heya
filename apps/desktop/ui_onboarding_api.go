package main

import (
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
)

// guideAPIForm is what the friend fills in to give the agent a relay's or a
// model maker's API instead of a sign-in (main UI thread). provider is a
// firstrun.Providers ID, "" a relay of the friend's own.
type guideAPIForm struct {
	open             bool
	agent            firstrun.Agent
	provider         string
	base, model, key string
	// tried is what the form held when the friend last pressed 试一下: why
	// that failed shows only while the form still holds it, not under a
	// maker or key they have since changed to.
	tried firstrun.APIChoice
}

// choice is what the form holds, as the guide takes it.
func (f *guideAPIForm) choice() firstrun.APIChoice {
	return firstrun.APIChoice{Agent: f.agent, Provider: f.provider, BaseURL: f.base, Model: f.model, Key: f.key}
}

var iconKey = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 20 3m-3 3 2.5 2.5M15 8l2 2"/></svg>`))

// guideAPICard opens the form, beside the two sign-in choices.
func (a *App) guideAPICard(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	off := g.Running || g.Fixed != "" && (!g.FixedAPI || g.FixedFree)
	card := ui.ButtonBase(c).FillWidth().Padding(14).Radius(12).Border(1, p.Line).Background(p.Card).Disabled(off)
	if card.Hovered() && !off {
		card.Border(1, p.AccentLine)
	}
	card.Children(func() {
		ui.Row(c).Gap(12).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Icon(c, iconKey).FontSize(22).TextColor(p.Ink)
			ui.Column(c).Gap(3).Grow(1).Children(func() {
				ui.Text(c, locales.OnboardingApiRelayTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
				ui.Text(c, locales.OnboardingApiRelayDetail()).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
		})
	})
	if card.Clicked() && !off {
		f := &a.guideAPI
		f.open = true
		if f.agent == "" {
			f.agent = firstrun.Claude
		}
		if g.Fixed != "" {
			f.agent = g.Fixed
		}
	}
}

// guideAPIView is the form: which agent, which maker (or a relay's address),
// a model if not the maker's, and the key, which is never shown.
func (a *App) guideAPIView(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.guideAPI
	busy := g.Running
	ui.Text(c, locales.OnboardingApiIntro()).FontSize(kit.FontBody).TextColor(p.Ink)
	formRow(c, locales.OnboardingApiAgent(), func() {
		for _, agent := range []firstrun.Agent{firstrun.Claude, firstrun.Codex} {
			if pickChip(c, agent.Tool().Label, f.agent == agent).Disabled(busy || g.Fixed != "" && agent != g.Fixed).Clicked() && !busy {
				f.agent = agent
				if agent == firstrun.Codex {
					f.provider = "" // the makers' APIs are Claude's kind
				}
			}
		}
	})
	if f.agent == firstrun.Claude {
		formRow(c, locales.OnboardingApiService(), func() {
			ui.Row(c).Gap(6).Wrap().Grow(1).Children(func() {
				for _, provider := range firstrun.Providers {
					if pickChip(c, provider.Label, f.provider == provider.ID).Disabled(busy).Clicked() && !busy {
						f.provider = provider.ID
					}
				}
				if pickChip(c, locales.OnboardingApiRelay(), f.provider == "").Disabled(busy).Clicked() && !busy {
					f.provider = ""
				}
			})
		})
	}
	if f.provider == "" {
		formRow(c, locales.OnboardingApiAddress(), func() { kit.FieldInput(c, &f.base, locales.OnboardingApiAddressHint()).Grow(1).Disabled(busy) })
	}
	formRow(c, locales.OnboardingApiModel(), func() { kit.FieldInput(c, &f.model, modelHint(f)).Grow(1).Disabled(busy) })
	formRow(c, locales.OnboardingApiKey(), func() { kit.FieldInput(c, &f.key, locales.OnboardingApiKeyHint()).Password().Grow(1).Disabled(busy) })
	ui.Text(c, locales.OnboardingApiKeyPrivacy(f.agent.Tool().Label)).
		FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
	if busy {
		line := g.Line
		if line == "" {
			line = locales.OnboardingApiConnecting()
		}
		a.waitLine(c, line)
	}
	// The red row first, its ways out under it (统一规范版 第 9 屏).
	if !busy && g.Error != "" && f.choice() == f.tried {
		kit.ErrorRow(c, g.Error)
	}
	ui.Row(c).Gap(10).Children(func() {
		ready := strings.TrimSpace(f.key) != "" && (f.provider != "" || strings.TrimSpace(f.base) != "") && f.choice().HasAccountModel()
		if kit.PrimaryButton(c, locales.OnboardingApiTry()).Disabled(busy || !ready).Clicked() && !busy && ready {
			f.tried = f.choice()
			a.guide.ChooseAPI(a.context(), f.tried)
		}
		if busy && kit.OutlineButton(c, locales.OnboardingApiStop()).Clicked() {
			a.guide.Back()
		}
		if !busy && kit.OutlineButton(c, locales.OnboardingApiBack()).Clicked() {
			f.open = false
			a.guide.Back()
		}
	})
}

func modelHint(f *guideAPIForm) string {
	if provider, ok := firstrun.ProviderByID(f.provider); ok && f.choice().HasAccountModel() {
		return locales.OnboardingApiRecommendedModel(provider.Label)
	}
	return locales.AccountsModelHint()
}

// formRow is a label and its field, the labels lined up.
func formRow(c *ui.Context, label string, field func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).Width(34)
		ui.Row(c).Gap(6).AlignItems(ui.Center).Grow(1).Children(field)
	})
}

// pickChip is one choice of a few, the chosen one in the accent color.
func pickChip(c *ui.Context, label string, on bool) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	line, ink := p.Line, p.Ink2
	if on {
		line, ink = p.Accent, p.Accent
	}
	return ui.Button(c, label).Background(ui.Color{}).Border(1, line).TextColor(ink).FontSize(kit.FontBody).Padding(3, 10).Radius(kit.RadiusControl)
}
