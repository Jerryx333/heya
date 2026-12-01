package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

type providersHost struct{ a *App }

func (providersHost) SyncBlocked(c *ui.Context, b []heyaapi.ProviderSyncBlocked) { aiSyncBlocked(c, b) }
func (providersHost) SyncNotices(c *ui.Context, l heyaapi.AIProviders)           { aiSyncNotices(c, l) }
func (providersHost) MigrationReason(f heyaapi.ProviderMigrationFailure) string {
	return aiMigrationReason(f)
}
func (h providersHost) RetryMigration() {
	ctx := h.a.context()
	h.a.run(func() { h.a.state.RetryProviderMigration(ctx) })
}
func (h providersHost) Refresh() { h.a.refreshProviders() }
func (h providersHost) Add()     { h.a.openAIAdd() }
func (h providersHost) LocalFound(c *ui.Context, clis []heyaapi.LocalCLI, title, note string, busy bool) {
	h.a.aiLocalFound(c, clis, title, note, busy)
}
func (a *App) aiProvidersSegment(c *ui.Context, s appstate.Snapshot) {
	agents, accounts, providers := a.state.AgentsView(), a.state.AccountsView(), a.state.ProvidersView()
	rows := a.aiProviderRows(s, agents, accounts, providers)
	a.providersPage.View(c, agents, accounts, providers, len(rows), func(i int) { a.aiProviderRow(c, rows[i]) }, aiQuotaWidth, aiSwitchWidth)
}
