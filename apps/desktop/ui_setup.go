package main

import (
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
)

// A friend's Heya opens on the main window (; like
// Ikaga, which lets you in first and has you set things up from inside):
// until Heya is set up and answers, the window is the setup shell, the left
// column's card saying where setup is and the new task page holding the
// guide (ui_onboarding.go) over a box that takes the first task's words and
// sends them once Heya answers. The owner's build has no guide and never
// sees it.

// setupShown is whether this frame draws the setup shell, and the guide.
// Once Heya has answered, the shell is over for this run: a link lost or a
// device unpaired later is the two columns' and the pairing page's, as on
// the owner's build.
func (a *App) setupShown(snapshot appstate.Snapshot) (firstrun.Snapshot, bool) {
	if a.guide == nil || a.setupOver {
		return firstrun.Snapshot{}, false
	}
	g := a.guide.Snapshot()
	if g.Step == firstrun.Done && answered(snapshot.Connection) {
		if a.personal.guide && snapshot.Connection == appstate.Connected {
			return g, true
		}
		a.setupOver = true
		return g, false
	}
	return g, setupNeeded(g, snapshot.Connection)
}

// setupNeeded: the guide is not done, or it is and Heya has not answered
// yet (codex-sol: a first request that fails goes to Reconnecting, which
// is no answer either). Once it has, the two columns take over, the first
// task's words still in the box.
func setupNeeded(g firstrun.Snapshot, connection appstate.Connection) bool {
	return g.Step != firstrun.Done || !answered(connection)
}

// answered: Heya answered. Locked is an answer too: a new install's heya waits to
// join the account, and the locked page says so, with its error and buttons (codex-sol).
func answered(connection appstate.Connection) bool {
	return connection == appstate.Connected || connection == appstate.Locked
}

// setupView is the shell: the left column and the new task page.
func (a *App) setupView(c *ui.Context, g firstrun.Snapshot, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Fill().Children(func() {
		ui.Column(c).Width(a.navWidth()).FillHeight().Background(p.Nav).
			BorderWidth(0, 1, 0, 0).BorderColor(p.Line).Children(func() {
			ui.Column(c).Padding(14, 12, 6, 12).Gap(14).Children(func() {
				a.newTaskRow(c)
				a.setupCard(c, g, snapshot)
			})
		})
		ui.Column(c).Grow(1).FillHeight().Background(p.Ground).Children(func() {
			a.setupPane(c, g, snapshot)
		})
	})
	a.navResizer(c)
}

// setupStatus is where setup is, in a few words, and whether it stopped on
// an error, or works.
func setupStatus(g firstrun.Snapshot, snapshot appstate.Snapshot, signIn bool) (title string, failed, busy bool) {
	switch {
	case g.Step == firstrun.Done:
		switch {
		case snapshot.Connection == appstate.Incompatible:
			return snapshot.Note, true, false
		case snapshot.Connection == appstate.Revoked:
			return locales.SetupUnreachable(), true, false
		case snapshot.PairingError != "", snapshot.Connection == appstate.Unpaired && snapshot.Note != "":
			return locales.SetupUnreachable(), true, false
		}
		return locales.SetupConnecting(), false, true
	case g.Error != "" && !g.Running:
		return locales.SetupTrouble(), true, false
	case g.Step == firstrun.Move:
		return locales.SetupMove(), false, false
	case signIn:
		return locales.SetupSignIn(), false, false
	case g.Step == firstrun.Install:
		return locales.SetupInstalling(), false, g.Running
	case g.Step == firstrun.Login:
		return locales.SetupLogin(), false, g.Running
	case g.Step == firstrun.Start:
		return locales.SetupStarting(), false, g.Running
	case g.Running:
		return locales.SetupTesting(), false, true
	}
	return locales.SetupChoose(), false, false
}

// setupCard is the left column's entry: where setup is; clicking it shows
// the new task page, where the guide is.
func (a *App) setupCard(c *ui.Context, g firstrun.Snapshot, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	title, failed, busy := setupStatus(g, snapshot, a.guideSignIn(g))
	line := p.AccentLine
	if failed {
		line = p.Danger
	}
	card := ui.ButtonBase(c).FillWidth().Padding(12).Radius(kit.RadiusBox).Border(1, line).Background(p.Card)
	if card.Hovered() {
		card.Background(p.Card2)
	}
	card.Children(func() {
		ui.Column(c).Gap(4).Grow(1).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				if busy {
					a.spinner(c)
				}
				color := p.Accent
				if failed {
					color = p.Danger
				}
				ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(color)
			})
			hint := locales.SetupReadyHint()
			if failed {
				hint = locales.SetupRetryHint()
			}
			if snapshot.Connection == appstate.Incompatible {
				hint = locales.SetupUpdateHint() // retrying cannot fix a version mismatch
			}
			ui.Text(c, hint).FontSize(kit.FontCaption).TextColor(p.Ink2)
		})
	})
	if card.Clicked() {
		a.newTask()
	}
}

// setupPane is the new task page while Heya is set up: the guide, or the
// wait for Heya's first answer, over the box for the first task.
func (a *App) setupPane(c *ui.Context, g firstrun.Snapshot, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	ui.Scroll(c).Grow(1).Padding(36, 40).Children(func() {
		ui.Column(c).MaxWidth(760).FillWidth().Margin(0, ui.Auto).Gap(14).Children(func() {
			ui.Text(c, locales.SetupTitle()).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong)
			ui.Column(c).FillWidth().Gap(14).Padding(20).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
				ui.Text(c, locales.SetupHeading()).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong)
				ui.Text(c, locales.SetupIntro()).
					FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.5).Pretty()
				if g.Step == firstrun.Done {
					if a.personal.guide && snapshot.Connection == appstate.Connected {
						a.guidePersonal(c)
					} else {
						a.setupConnecting(c, snapshot)
					}
					return
				}
				a.guideView(c, g)
			})
			a.composerView(c, composer{
				draft:       &a.newDraft,
				placeholder: locales.SetupPlaceholder(),
				minLines:    4,
				maxLines:    12,
				enabled:     true,
				held:        true,
				send:        func(string, []string) {},
			})
		})
	})
}

// setupConnecting is the wait for Heya's first answer once the guide is
// done: Heya is new, and takes no signed request in its first
// minute, the pairing one neither; or why pairing failed, to try again.
func (a *App) setupConnecting(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	if snapshot.Connection == appstate.Incompatible {
		kit.ErrorRow(c, snapshot.Note)
		return
	}
	message, button := "", ""
	switch {
	case snapshot.Connection == appstate.Revoked:
		message, button = locales.SetupRevoked(), locales.SetupReconnect()
	case snapshot.Pairing:
	case snapshot.PairingError != "":
		message, button = snapshot.PairingError, locales.SetupRetry()
	case snapshot.Connection == appstate.Unpaired && snapshot.Note != "":
		message, button = snapshot.Note, locales.SetupReconnect()
	}
	if button == "" {
		a.waitLine(c, locales.SetupConnecting())
		ui.Text(c, locales.SetupFirstConnection()).FontSize(kit.FontBody).TextColor(p.Ink2)
		ui.Text(c, locales.OnboardingBackgroundNote()).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.5).Pretty()
		return
	}
	kit.ErrorRow(c, message)
	if kit.PrimaryButton(c, button).Clicked() {
		ctx := a.context()
		a.run(func() { _ = a.state.AutoPair(ctx, deviceName()) })
	}
}
