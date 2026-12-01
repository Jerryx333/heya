package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// guideView is the first-run guide on a Mac new to Heya: Heya installs
// what it runs on, has the friend sign in to their AI, and starts itself
// from the engine it carries; then it pairs as always. Since  it is a
// card on the main window's new task page (ui_setup.go), not a page of its
// own before the window.
func (a *App) guideView(c *ui.Context, g firstrun.Snapshot) {
	ui.Column(c).Gap(16).FillWidth().Children(func() {
		signIn := a.guideSignIn(g)
		guideSteps(c, g.Step, g.API || g.Step == firstrun.Choose && a.guideAPI.open, a.cloud != nil, signIn)
		switch {
		case g.Step == firstrun.Move:
			guideMove(c)
		case signIn:
			a.cloudSignIn(c)
			return
		}
		switch g.Step {
		case firstrun.Choose:
			a.guideChoose(c, g)
		case firstrun.Install:
			a.guideInstall(c, g)
		case firstrun.Login:
			if g.Free {
				a.guideFree(c, g)
			} else {
				a.guideLogin(c, g)
			}
		case firstrun.Start:
			a.guideStart(c, g)
		}
		// The relay form says why its try failed, and tries again, itself.
		// Else the red row and its ways out (统一规范版 第 9 屏).
		if g.Error != "" && !g.Running && !(g.Step == firstrun.Choose && a.guideAPI.open) {
			kit.ErrorRow(c, g.Error)
			ui.Row(c).Gap(10).FillWidth().Children(func() {
				// Heya is set up for one agent (Fixed): there is no other to take.
				if g.Fixed == "" && kit.OutlineButton(c, locales.OnboardingOtherAI()).Clicked() {
					a.guide.Back()
				}
				ui.Spacer(c)
				if kit.PrimaryButton(c, locales.CommonRetry()).Clicked() {
					a.guide.Retry(a.context())
				}
			})
		}
	})
}

func guideStepNames() []struct {
	step firstrun.Step
	name string
} {
	return []struct {
		step firstrun.Step
		name string
	}{{firstrun.Choose, locales.OnboardingChooseStep()}, {firstrun.Install, locales.OnboardingInstallStep()}, {firstrun.Login, locales.OnboardingLoginStep()}, {firstrun.Start, locales.OnboardingStartStep()}}
}

// guideSignIn: the guide shows the Heya account's sign-in  before
// choosing the AI, on a build that knows the nodes, until signed in or put
// off. A guide already past choosing (left halfway) does not go back to it.
func (a *App) guideSignIn(g firstrun.Snapshot) bool {
	cs := a.cloud
	return cs != nil && cs.session == nil && g.Step == firstrun.Choose && !g.Running && g.Fixed == "" && !a.guideAPI.open
}

// guideSteps is where the guide is: done ones ticked, the current one in
// the accent color. With an API  there is no sign-in. account: the
// Heya account's sign-in comes first, and signIn that it is now.
func guideSteps(c *ui.Context, at firstrun.Step, api, account, signIn bool) {
	if at == firstrun.Move {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	names := guideStepNames()
	if api {
		names = []struct {
			step firstrun.Step
			name string
		}{names[0], names[1], names[3]}
	}
	if account {
		names = append([]struct {
			step firstrun.Step
			name string
		}{{firstrun.Move, locales.OnboardingAccountStep()}}, names...)
	}
	// 统一规范版: the steps in one quiet line, done ones ticked, the current
	// one in the accent, a dot between them.
	ui.Row(c).Gap(7).AlignItems(ui.Center).Wrap().Children(func() {
		for i, s := range names {
			color, weight := p.Ink3, 400
			done, now := s.step < at, s.step == at
			if signIn {
				done, now = false, s.step == firstrun.Move
			}
			switch {
			case done:
				color = p.Ink2
			case now:
				color, weight = p.Accent, 600
			}
			if i > 0 {
				ui.Text(c, "·").FontSize(kit.FontCaption).TextColor(p.Ink3) // l10n:content 分隔点
			}
			ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
				if done {
					ui.Icon(c, kit.IconCheck).FontSize(11).TextColor(color)
				}
				ui.Text(c, s.name).FontSize(kit.FontBody).FontWeight(weight).TextColor(color)
			})
		}
	})
}

func guideMove(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, locales.OnboardingMoveNote()).
		FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.5).Pretty()
	// A copy downloaded, moved: macOS may ask once more to open it.
	ui.Text(c, locales.OnboardingSecurityNote()).
		FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.5).Pretty()
	ui.Row(c).Gap(10).Children(func() {
		if kit.PrimaryButton(c, locales.OnboardingOpenApplications()).Clicked() {
			c.OpenURL("file:///Applications/")
		}
		if kit.OutlineButton(c, locales.OnboardingQuit()).Clicked() {
			mygo.App.Quit()
		}
	})
}

func (a *App) guideChoose(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	if a.guideAPI.open {
		a.guideAPIView(c, g)
		return
	}
	type option struct {
		agent       firstrun.Agent
		icon        *ui.SVG
		title, plan string
	}
	options := []option{
		{firstrun.Claude, kit.IconClaude, locales.OnboardingClaudeTitle(), locales.OnboardingClaudeSubscription()},
		{firstrun.Codex, kit.IconCodex, locales.OnboardingCodexTitle(), locales.OnboardingCodexSubscription()},
		{firstrun.Agy, kit.IconSpark, firstrun.AgyCLI.Label, locales.OnboardingAgyDetail()},
	}
	// One already installed and signed in here, the friend's own:
	// on top, on its own, so they go on with it in one click.
	ready := func(agent firstrun.Agent) bool { return g.Have[agent.Tool().Name] && g.Signed[agent] }
	note := locales.OnboardingChooseNote()
	if ready(firstrun.Claude) || ready(firstrun.Codex) || ready(firstrun.Agy) {
		note = locales.OnboardingChooseReadyNote()
	}
	ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink)
	choice := func(o option, top bool) {
		agent := o.agent
		off := g.Running || g.Fixed != "" && (agent != g.Fixed || g.FixedFree)
		line := p.Line
		if top {
			line = p.AccentLine
		}
		card := ui.ButtonBase(c).FillWidth().Padding(14).Radius(kit.RadiusBox).Border(1, line).Background(p.Card).Disabled(off)
		if card.Hovered() && !off {
			card.Border(1, p.AccentLine)
		}
		card.Children(func() {
			ui.Row(c).Gap(12).AlignItems(ui.Center).Grow(1).Children(func() {
				ui.Icon(c, o.icon).FontSize(22).TextColor(p.Ink)
				ui.Column(c).Gap(3).Grow(1).Children(func() {
					ui.Text(c, o.title).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
					ui.Text(c, o.plan).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
				if g.Have[agent.Tool().Name] {
					kit.Tag(c, locales.OnboardingInstalled())
				}
				if g.Signed[agent] {
					kit.Tag(c, locales.OnboardingSignedIn())
				}
			})
		})
		if card.Clicked() && !off {
			a.guide.Choose(a.context(), agent)
		}
	}
	for _, o := range options {
		if ready(o.agent) {
			label := o.agent.Tool().Label
			choice(option{o.agent, o.icon, locales.OnboardingReadyTitle(label), locales.OnboardingReadyDetail()}, true)
		}
	}
	// The key card next: a newcomer more often has a maker's key than a
	// subscription, and could not tell which card was theirs.
	if g.Fixed != firstrun.Agy {
		a.guideAPICard(c, g)
	}
	for _, o := range options {
		if !ready(o.agent) {
			choice(o, false)
		}
	}
	if g.Fixed != firstrun.Agy {
		a.guideFreeCard(c, g)
	}
	if g.Fixed != "" {
		note := locales.OnboardingFixedAI(g.Fixed.Tool().Label)
		if g.FixedFree {
			note = locales.OnboardingFixedFree(g.Fixed.Tool().Label, firstrun.Xhz.Label)
		} else if g.FixedAPI {
			note = locales.OnboardingFixedAPI(g.Fixed.Tool().Label)
		}
		ui.Text(c, note).
			FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	}
	ui.Text(c, locales.OnboardingInstallNote()).
		FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
}

func (a *App) guideInstall(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	guideVia(c, g)
	kit.NavGroup(c, func() {
		for i, tool := range []firstrun.Tool{firstrun.HerdrCore, g.Agent.Tool()} {
			if i > 0 {
				kit.NavRule(c)
			}
			ui.Row(c).Padding(10, 14).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Text(c, tool.Shown()).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
				switch {
				case g.Have[tool.Name]:
					ui.Icon(c, kit.IconCheck).FontSize(14).TextColor(p.Online)
				case g.Installing == tool.Name && g.Running:
					a.spinner(c)
				case g.Shadowed == tool.Name:
					ui.Text(c, locales.OnboardingNewInstalled()).FontSize(kit.FontCaption).TextColor(p.Ink3)
				default:
					ui.Text(c, locales.OnboardingPendingInstall()).FontSize(kit.FontCaption).TextColor(p.Ink3)
				}
			})
		}
	})
	guideLine(c, g)
}

func (a *App) guideLogin(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	account := "Claude"
	if g.Agent == firstrun.Codex {
		account = "ChatGPT"
	}
	note := locales.OnboardingLoginNote(account)
	if g.Agent == firstrun.Agy {
		note = locales.OnboardingAgyLoginNote()
	}
	ui.Text(c, note).
		FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.5).Pretty()
	if g.Running {
		a.waitLine(c, locales.OnboardingWaitingLogin())
	}
	if g.AsksCode && g.Running {
		ui.Text(c, locales.OnboardingCodeNote()).FontSize(kit.FontBody).TextColor(p.Ink2)
		ui.Row(c).Gap(8).FillWidth().AlignItems(ui.Center).Children(func() {
			kit.FieldInput(c, &a.guideCode, locales.OnboardingCode()).Grow(1)
			if kit.PrimaryButton(c, locales.OnboardingSubmit()).Clicked() {
				code := a.guideCode
				a.guideCode = ""
				a.run(func() { _ = a.guide.Answer(code) })
			}
		})
	}
	ui.Row(c).Gap(10).FillWidth().Children(func() {
		back := locales.OnboardingOtherAI()
		if g.Fixed != "" {
			back = locales.CommonBack()
		}
		if g.Running && kit.OutlineButton(c, back).Clicked() {
			a.guide.Back()
		}
		ui.Spacer(c)
		if g.LoginURL != "" && g.Running && kit.OutlineButton(c, locales.OnboardingReopenLogin()).Clicked() {
			c.OpenURL(g.LoginURL)
		}
	})
}

func (a *App) guideStart(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	guideVia(c, g)
	if g.Running {
		// The free source's real task  runs after the start: a minute or two.
		if g.Trying {
			a.waitLine(c, locales.OnboardingFreeTrying())
		} else {
			a.waitLine(c, locales.OnboardingStarting())
		}
	}
	ui.Text(c, locales.OnboardingBackgroundNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.5).Pretty()
	guideLine(c, g)
}

// guideVia is what answered the address and key.
func guideVia(c *ui.Context, g firstrun.Snapshot) {
	if g.API && g.Via != "" {
		p := kit.Colors(c.Theme().Dark)
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Icon(c, kit.IconCheck).FontSize(12).TextColor(p.Online)
			ui.Text(c, locales.OnboardingConnected(g.Via)).FontSize(kit.FontBody).TextColor(p.Ink2)
		})
	}
}

// guideLine is the last line the running command printed.
func guideLine(c *ui.Context, g firstrun.Snapshot) {
	if g.Line != "" && g.Running {
		kit.MonoText(c, g.Line, kit.FontCaption).SingleLine()
	}
}
