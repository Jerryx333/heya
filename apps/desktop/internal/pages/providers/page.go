package providers

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type Host interface {
	SyncBlocked(*ui.Context, []heyaapi.ProviderSyncBlocked)           // UI thread.
	SyncNotices(*ui.Context, heyaapi.AIProviders)                     // UI thread.
	MigrationReason(heyaapi.ProviderMigrationFailure) string          // UI thread.
	RetryMigration()                                                 // UI thread, starts background migration.
	Refresh()                                                        // UI thread, starts background refresh.
	Add()                                                            // UI thread.
	LocalFound(*ui.Context, []heyaapi.LocalCLI, string, string, bool) // UI thread.
}

type Page struct{ host Host }

func New(host Host) *Page { return &Page{host: host} }

// Left leaves the shared add and detail forms to the settings window.
func (p *Page) Left() {}

// aiProvidersSegment is the 供应商 segment's body.
func (a *Page) View(c *ui.Context, agents appstate.AgentsView, accounts appstate.AccountsView, providers appstate.ProvidersView, rowCount int, drawRow func(int), quotaWidth, switchWidth float32) {
	p := kit.Colors(c.Theme().Dark)
	if providers.List != nil {
		a.host.SyncBlocked(c, providers.List.Sync.Blocked)
		a.host.SyncNotices(c, *providers.List)
		for _, failure := range providers.List.Migration.Failed {
			kit.ErrorRowWith(c, locales.AiProviderMigrationFailed(failure.Name, a.host.MigrationReason(failure)), "", func() {
				if kit.CompactOutlineButton(c, locales.CommonRetry()).Disabled(providers.Working != "").Clicked() {
					a.host.RetryMigration()
				}
			})
		}
	}
	if providers.FailedID == "migration" && providers.Failed != "" {
		kit.ErrorRow(c, providers.Failed)
	}
	for _, err := range []string{agents.Error, accounts.Error} {
		if err != "" {
			kit.ErrorRow(c, err)
		}
	}
	if providers.ReadError != "" {
		kit.ErrorRowWith(c, locales.AiProvidersReadFailed(providers.ReadError), "", func() {
			if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
				a.host.Refresh()
			}
		})
	}
	if providers.List != nil && providers.List.Unreadable {
		kit.ErrorRow(c, locales.AiProvidersDataUnreadable())
	}
	if rowCount == 0 && providers.List == nil && providers.ReadError == "" {
		kit.TeamText(c, locales.AiProvidersLoading())
		return
	}
	var local []heyaapi.LocalCLI
	if accounts.List != nil {
		local = accounts.List.Local
	}
	if rowCount == 0 {
		if aiProvidersEmpty(c) {
			a.host.Add()
		}
		a.host.LocalFound(c, local, locales.AiProvidersFoundTitle(), locales.AiProvidersFoundNote(), accounts.Working != "")
		return
	}
	ui.Row(c).FillWidth().Gap(16).AlignItems(ui.End).Children(func() {
		ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
			ui.Text(c, locales.AiProvidersTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.AiProvidersNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		if kit.PrimaryButton(c, locales.AiProvidersAdd()).Shrink(0).Clicked() {
			a.host.Add()
		}
	})
	kit.NavGroup(c, func() {
		ui.Row(c).FillWidth().Gap(12).Padding(8, 16).Background(p.Card2).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Width(24).Shrink(0)
			ui.Text(c, locales.AiProvidersTitle()).FontSize(kit.FontCaption).TextColor(p.Ink3).Grow(1)
			ui.Text(c, locales.AiProvidersColQuota()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(quotaWidth).Shrink(0)
			ui.Text(c, locales.AiProvidersColOn()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(switchWidth).Shrink(0)
			ui.Box(c).Width(28).Shrink(0)
		})
		for i := range rowCount {
			kit.NavRule(c)
			drawRow(i)
		}
	})
	more := make([]heyaapi.LocalCLI, 0, len(local))
	for _, cli := range local {
		if !cli.Added {
			more = append(more, cli)
		}
	}
	a.host.LocalFound(c, more, locales.AiProvidersMoreTitle(), locales.AiProvidersMoreNote(), accounts.Working != "")
}

func aiProvidersEmpty(c *ui.Context) bool {
	clicked := false
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Gap(16).Padding(24).AlignItems(ui.Center).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		ui.Box(c).Size(48, 48).Shrink(0).Radius(kit.RadiusBox).Background(p.AccentSoft).Children(func() {
			ui.Icon(c, kit.IconPlus).FontSize(20).TextColor(p.Accent).Margin(ui.Auto)
		})
		ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
			ui.Text(c, locales.AiProvidersEmptyTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.AiProvidersEmptyNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		clicked = kit.PrimaryButton(c, locales.AiProvidersAdd()).Shrink(0).Clicked()
	})
	return clicked
}
