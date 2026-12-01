package main

import (
	"heya/apps/desktop/locales"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

func localCLIStatus(cli heyaapi.LocalCLI) (string, bool) {
	switch {
	case cli.Added:
		return locales.AccountsLocalAdded(), false
	case cli.Version == "":
		return locales.AccountsLocalUnknownVersion(cli.MinVersion), false
	case cli.TooOld:
		return locales.AccountsLocalOldVersion(cli.MinVersion), false
	case cli.SignedIn == nil:
		return locales.AccountsLocalUnverified(), false
	case !*cli.SignedIn:
		return locales.AccountsLocalSignedOut(), false
	default:
		return locales.AccountsLocalSignedIn(), true
	}
}

func (a *App) accountLocalCLIs(c *ui.Context, clis []heyaapi.LocalCLI, busy bool) {
	found := false
	for _, cli := range clis {
		found = found || cli.Found
	}
	if !found {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(10).Padding(14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		ui.Text(c, locales.AccountsLocalFound()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		for _, cli := range clis {
			if !cli.Found {
				continue
			}
			status, ready := localCLIStatus(cli)
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
				ui.Text(c, strings.TrimSpace(cli.CLI+" "+cli.Version)+" · "+status).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
				if ready && kit.PrimaryButton(c, locales.AccountsLocalAdd()).Label(locales.AccountsLocalAddCLI(cli.CLI)).Disabled(busy).Clicked() && !busy {
					a.addLocalCLI(cli)
				}
			})
		}
		ui.Text(c, locales.AccountsLocalDetail()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
	})
}

// addLocalCLI adds the CLI found on this Mac with the sign-in it has (加入).
func (a *App) addLocalCLI(cli heyaapi.LocalCLI) {
	ctx := a.context()
	a.run(func() { a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: cli.Kind, Local: true}) })
}
