package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// aiSyncOnlyRows includes remote providers that cannot be used locally yet,
// and subscription hints. A quarantine can be acknowledged from its row.
func (a *App) aiSyncOnlyRows(list heyaapi.AIProviders, accounts appstate.AccountsView) []aiProviderRow {
	var rows []aiProviderRow
	for i := range list.Sync.Pending {
		pending := &list.Sync.Pending[i]
		found := false
		for _, provider := range list.Providers {
			if !pending.ArchiveOnly && (provider.UID != "" && provider.UID == pending.UID || provider.UID == "" && pending.ID != "" && pending.ID == provider.ID) {
				found = true
				break
			}
		}
		if !found {
			name := pending.Name
			if name == "" {
				name = locales.AiSyncUnnamed()
			}
			row := aiProviderRow{kind: providerMagpie, name: name, sync: pending, hintOnly: true}
			view := a.state.ProvidersView()
			if view.FailedID == pending.ID {
				row.problem = view.Failed
			}
			rows = append(rows, row)
		}
	}
	for _, remote := range list.Elsewhere {
		if remote.Kind != "claude" && remote.Kind != "chatgpt" || remote.Here != "missing" && remote.Here != "signed-out" && remote.Here != "signed-in" {
			continue
		}
		name := remote.Label
		if remote.Kind == "claude" {
			name = locales.AiSyncClaude()
		} else if name == "" {
			name = "ChatGPT"
		} // l10n:content product name
		row := aiProviderRow{kind: providerSubscription, name: name, credential: remote.LocalAccount, status: locales.AiSyncElsewhere(remote.Computer), hintOnly: true, busy: accounts.Working != ""}
		if remote.Here == "signed-in" {
			if remote.LocalAccount != "" {
				row.status = locales.AiSyncOtherComputers(remote.Computer)
				row.signedIn = true
				rows = append(rows, row)
			}
			continue
		}
		if remote.Kind == "claude" {
			row.login = a.aiClaudeLoginHow
		} else {
			// Wait for local accounts before choosing a login path. A read failure must
			// not turn an existing account into an invitation to create another one.
			row.busy = row.busy || accounts.List == nil
			row.login = a.aiAddChatGPT
			if accounts.List != nil {
				for _, account := range accounts.List.Accounts {
					if account.Kind == "chatgpt" && (account.Name == remote.LocalAccount || remote.Identity == "" && remote.LocalAccount == "" && account.Label == remote.Label) {
						row.login = func() {
							a.confirmAccount(account, "login", locales.AisSignInAgain(), locales.AisSignInDetail(), locales.AisSignIn())
						}
						break
					}
				}
				row.busy = row.busy || accounts.List.Login != nil && accounts.List.Login.State == "running"
			}
		}
		rows = append(rows, row)
	}
	return rows
}

func (a *App) aiProviderSyncLine(c *ui.Context, pending heyaapi.ProviderSyncState, local bool) {
	p := kit.Colors(c.Theme().Dark)
	text, failed := pending.Reason, false
	switch pending.State {
	case "key-pending":
		text = locales.AiSyncKeyPending()
		if pending.Reason == "对方忙，稍后自动重试" { // l10n:content backend reason
			text = locales.AiSyncPeerBusy()
		} else if pending.Source != "" {
			text = locales.AiSyncKeyPendingSource(pending.Source)
		}
	case "keychain", "config":
		text, failed = locales.AiSyncStoreFailed(aiSyncReason(pending.Reason)), true
	case "confirmation-pending":
		text = locales.AiSyncConfirmation()
		if pending.ArchiveOnly {
			text = locales.AiSyncReviewOldDeletion(pending.UID)
		}
	case "local-missing":
		text = locales.AiSyncLocalMissing()
	case "in-use":
		text = aiSyncReason(pending.Reason)
	}
	if text == "" {
		return
	}
	ink := p.Ink2
	if failed {
		ink = p.Danger
	}
	ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(ink).LineHeight(1.4).Shrink(1)
		if pending.State == "confirmation-pending" && (local && pending.CanDelete || pending.RemoteOnly || pending.ArchiveOnly) {
			a.aiProviderConfirmationAction(c, pending, local)
		}
		if failed {
			view := a.state.ProvidersView()
			label := locales.CommonRetry()
			if pending.ID != "" && view.Working == pending.ID {
				label = locales.AiSyncRetrying()
			}
			if kit.CompactOutlineButton(c, label).Disabled(pending.ID == "" || view.Working != "").Clicked() {
				ctx := a.context()
				a.run(func() { a.state.RetryProviderSync(ctx, pending.ID) })
			}
		}
	})
}

func (a *App) aiProviderConfirmationAction(c *ui.Context, pending heyaapi.ProviderSyncState, local bool) {
	label := locales.AiSyncKeepQuarantined()
	local = local && pending.CanDelete && !pending.ArchiveOnly
	if pending.ArchiveOnly {
		label = locales.AiSyncArchiveOldDeletion()
	} else if local {
		label = locales.AiSyncDeletePendingRow()
	}
	view := a.state.ProvidersView()
	if kit.CompactOutlineButton(c, label).Disabled(pending.ID == "" || view.Working != "").Clicked() {
		ctx := a.context()
		a.run(func() {
			if !local || a.askDanger(locales.AiDetailDeleteTitle(), locales.AiDetailDeleteQuestion(pending.Name), locales.AiDetailDeleteDetail(), locales.CommonDelete()) {
				a.state.ResolveProviderSync(ctx, pending.ID, !local)
			}
		})
	}
}

// The backend currently sends prose reasons, not reason codes. Translate only
// its known display strings; unknown reasons remain visible without guessing.
func aiSyncReason(reason string) string {
	switch reason {
	case "钥匙串写入或撤回失败": // l10n:content backend reason
		return locales.AiSyncKeychainReason()
	case "配置写入失败，等待重试": // l10n:content backend reason
		return locales.AiSyncConfigReason()
	case "待删除：正在使用，空闲后生效": // l10n:content backend reason
		return locales.AiSyncDeletePending()
	case "待停用：正在使用，空闲后生效": // l10n:content backend reason
		return locales.AiSyncDisablePending()
	case "待删除：请先让本机主聊天改用其他账号": // l10n:content backend reason
		return locales.AiSyncMainReference()
	}
	return reason
}

func aiSyncBlocked(c *ui.Context, blocked []heyaapi.ProviderSyncBlocked) {
	for _, block := range blocked {
		text := locales.AiSyncBlocked(block.Computer, block.Reason)
		if block.Reason == "对方公钥已变化，需要重新确认" { // l10n:content backend reason
			text = locales.AiSyncIdentityChanged(block.Computer)
		}
		kit.ErrorRow(c, text)
	}
}

// aiSyncNotices keeps key replacement and legacy adoption failures visible in Settings.
func aiSyncNotices(c *ui.Context, list heyaapi.AIProviders) {
	p := kit.Colors(c.Theme().Dark)
	for _, warning := range list.Sync.Warnings {
		name := warning.Name
		if name == "" {
			for _, provider := range list.Providers {
				if provider.UID == warning.UID {
					name = provider.Name
					break
				}
			}
		}
		if name == "" {
			name = locales.AiSyncUnnamed()
		}
		ui.Text(c, locales.AiSyncKeyReplaced(name)).FontSize(kit.FontBody).TextColor(p.Ink2).FillWidth().Padding(12)
	}
	for _, legacy := range list.Sync.Legacy {
		reason := legacy.Reason
		switch reason {
		case "这家要先在这台换一次密钥才能同步": // l10n:content backend reason
			reason = locales.AiSyncLegacyKey()
		case "Pi 的本机配置不同步", "pi 的本机配置不同步": // l10n:content backend reason
			reason = locales.AiSyncLegacyLocal()
		}
		ui.Text(c, legacy.Account+" · "+reason).FontSize(kit.FontBody).TextColor(p.Ink2).FillWidth().Padding(12)
	}
}
