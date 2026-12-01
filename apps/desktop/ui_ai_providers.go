package main

import (
	"fmt"
	"math"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI → 供应商 ( 第②b2步): one list of where the models come
// from — the subscriptions (/app/ais), API provider's API-key providers and the
// API-key accounts from before magpie (/api/ai/providers) — each with its
// billing, a line on how it is, a switch and a way into its details. With
// none, a card to add one and what Heya found on this Mac. A card at the
// foot says how API provider is.

// Kinds of provider row, in the order the list draws them.
const (
	providerSubscription = "subscription"
	providerMagpie       = "magpie"
	providerLegacy       = "legacy"
	providerFree         = "free"
)

// aiProviderRow is one provider as the list draws it. Problem is why it is
// in trouble ("" when it is not); Off that it is switched off; toggle nil
// when there is no way to turn it on and off from here, and locked why the
// switch cannot be used, said on the row. Billing is heya's word
// for how it is paid ("" when heya does not say: the kind tells). Relogin,
// when set, signs a signed-out subscription in again from the row.
type aiProviderRow struct {
	kind, id, name string
	billing        string
	week           *heyaapi.QuotaWindow
	resetsAt       *int64 // the reset time to say when there is no week window
	status         string
	problem        string
	off            bool
	toggle         func(on bool)
	relogin        func()
	busy           bool
	locked         string
	openAgents     func() // when the switch is held by a tool turned off: shows it on the Agent page
	sync           *heyaapi.ProviderSyncState
	hintOnly       bool // remote entries have no local switch or details
	login          func()
	credential     string
	deviceStatus   string
	signedIn       bool // heya says the subscription is signed in: 已登录 on its line
}

// showInactiveAgents opens the Agent segment with its 未启用 tools unfolded, where a tool turned off is turned on.
func (a *App) showInactiveAgents() {
	a.closeAIDetail()
	a.agentsSeg, a.agentsAdding, a.agentsTool = agentSegAgents, false, ""
	*a.agentMenu("inactive") = true
}

var iconChevron = kit.Svg(`<path d="m9 18 6-6-6-6"/>`)

// aiAgentName is how a provider's Agent is called. These are product names.
func aiAgentName(agent string) string {
	switch agent {
	case "claude":
		return "Claude Code" // l10n:content product name
	case "codex":
		return "Codex" // l10n:content product name
	case "pi":
		return "Pi" // l10n:content product name
	case "native-api":
		return locales.AiAgentNative()
	}
	return agent
}

// aiSubscriptionSource says whether an /app/ais source is a subscription:
// what heya says it is billed by; an older heya that does not say, an
// account whose models are billed by subscription, or a Claude or ChatGPT
// sign-in (the vendor is the account's kind).
func aiSubscriptionSource(source heyaapi.AISource) bool {
	if source.Kind != "account" {
		return false
	}
	if source.Billing != "" {
		return source.Billing == "subscription"
	}
	if source.Vendor == "claude" || source.Vendor == "chatgpt" {
		return true
	}
	for _, model := range source.Models {
		if model.Cost != nil && *model.Cost == "subscription" {
			return true
		}
	}
	return false
}

// aiAgentAccount is the Agent page's account of a catalog source id
// 「agent/account」, nil when the page has none.
func aiAgentAccount(page *heyaapi.AgentsPage, id string) (*heyaapi.AgentRow, *heyaapi.AgentAccount) {
	agentID, accountID, ok := strings.Cut(id, "/")
	if page == nil || !ok {
		return nil, nil
	}
	for i := range page.Agents {
		if page.Agents[i].ID != agentID {
			continue
		}
		for j := range page.Agents[i].Accounts {
			if page.Agents[i].Accounts[j].ID == accountID {
				return &page.Agents[i], &page.Agents[i].Accounts[j]
			}
		}
	}
	return nil, nil
}

// aiAgentAccountByCredential is the Agent page's account carrying this
// credential name (the name /api/accounts and the legacy list use).
func aiAgentAccountByCredential(page *heyaapi.AgentsPage, credential string) (*heyaapi.AgentRow, *heyaapi.AgentAccount) {
	if page == nil || credential == "" {
		return nil, nil
	}
	for i := range page.Agents {
		for j := range page.Agents[i].Accounts {
			if page.Agents[i].Accounts[j].Credential == credential {
				return &page.Agents[i], &page.Agents[i].Accounts[j]
			}
		}
	}
	return nil, nil
}

// aiProviderRows are the list's rows: subscriptions, API provider's providers,
// the API-key accounts from before, then the free sources, each in the order
// heya lists them.
func (a *App) aiProviderRows(snapshot appstate.Snapshot, agents appstate.AgentsView, accounts appstate.AccountsView, providers appstate.ProvidersView) []aiProviderRow {
	var rows []aiProviderRow
	now := a.now().UnixMilli()
	if snapshot.Team.AIs != nil {
		rows = a.aiSubscriptionRows(snapshot, agents, accounts, now)
	}
	if list := providers.List; list != nil {
		for _, provider := range list.Providers {
			row := aiProviderRow{kind: providerMagpie, id: provider.ID, name: provider.Name, busy: providers.Working != ""}
			for _, bound := range provider.Bound {
				row.off = row.off || bound.Disabled
			}
			var parts []string
			if provider.KeyMasked != "" {
				parts = append(parts, provider.KeyMasked)
			}
			if len(provider.AgentsAvailable) > 0 {
				names := make([]string, 0, len(provider.AgentsAvailable))
				for _, agent := range provider.AgentsAvailable {
					names = append(names, aiAgentName(agent))
				}
				parts = append(parts, locales.AiProvidersForAgents(strings.Join(names, locales.CommonListSeparator())))
			}
			row.status = strings.Join(parts, " · ")
			if providers.FailedID == provider.ID {
				row.problem = providers.Failed
			}
			// Its 号's last fault, by the catalog entries it is bound to; API provider's are billed by use.
			entries := make([]string, 0, len(provider.Bound))
			for _, bound := range provider.Bound {
				entries = append(entries, bound.Agent+"/"+bound.Account)
			}
			aiRowFault(&row, aiFaultFor(snapshot.Team.AIs, entries...), "metered")
			id := provider.ID
			row.toggle = func(on bool) {
				ctx := a.context()
				a.run(func() { a.state.SetProviderDisabled(ctx, id, !on) })
			}
			for i := range list.Sync.Pending {
				pending := &list.Sync.Pending[i]
				if !pending.ArchiveOnly && (provider.UID != "" && pending.UID == provider.UID || provider.UID == "" && pending.ID != "" && pending.ID == provider.ID) {
					row.sync = pending
					break
				}
			}
			rows = append(rows, row)
		}
		for _, hint := range a.aiSyncOnlyRows(*list, accounts) {
			attached := false
			if hint.credential != "" {
				for i := range rows {
					if rows[i].kind == providerSubscription && rows[i].credential == hint.credential {
						rows[i].deviceStatus = hint.status
						rows[i].signedIn = rows[i].signedIn || hint.signedIn
						attached = true
						break
					}
				}
			}
			if !attached && !hint.signedIn {
				rows = append(rows, hint)
			}
		}

		for _, legacy := range list.Legacy {
			rows = append(rows, a.aiLegacyProviderRow(snapshot, agents, accounts, providers, legacy))
		}
	}
	if snapshot.Team.AIs != nil {
		rows = append(rows, a.aiFreeRows(snapshot, agents, accounts, now)...)
	}
	return rows
}

// aiSourceBilling is what heya says the /app/ais source with this id is billed
// by, "" when it does not say or there is no such source.
func aiSourceBilling(ais *heyaapi.AIs, id string) string {
	if ais == nil {
		return ""
	}
	for _, source := range ais.Sources {
		if source.ID == id {
			return source.Billing
		}
	}
	return ""
}

// aiProviderSignIn says how a subscription's sign-in is (方案 B):
// heya says it is not signed in → 没登录; heya says it is → 已登录 on the line
// (第 2 屏). One of its models' seats failed its last job (state error): the
// seat's error label (/api/seats/status error: an HTTP code or heya's kind of
// failure) says what — a sign-in failure → 登录有问题, anything else said as
// it is (服务暂时不可用（503）, 出错了（超时）), no label → 出错了; not by the
// state alone (需求屏 3). Only a sign-in problem offers 重新登录, and only
// where Heya can sign the account in again (a ChatGPT account of heya's own);
// elsewhere the line says to do it in the terminal.
func (a *App) aiProviderSignIn(row *aiProviderRow, failedSeats []string, signedIn *bool, old *heyaapi.Account, accounts appstate.AccountsView, seats *heyaapi.SeatStatusResponse) {
	out := signedIn != nil && !*signedIn
	failed, label := aiSeatFailure(failedSeats, seats)
	row.signedIn = signedIn != nil && *signedIn && !failed
	// Used up its quota explains a failed job better than the sign-in does.
	if !out && (!failed || row.problem != "") {
		return
	}
	if !out {
		if text, auth := aiSeatProblem(label); !auth {
			row.problem = text
			return
		}
	}
	a.aiOfferRelogin(row, old, accounts)
	switch {
	case out && row.relogin != nil:
		row.problem = locales.AiProvidersSignedOutShort()
	case out:
		row.problem = locales.AiProvidersSignedOut()
	case row.relogin != nil:
		row.problem = locales.AiProvidersSignInTrouble()
	default:
		row.problem = locales.AiProvidersSignInTroubleTerminal()
	}
}

// aiOfferRelogin gives the row 重新登录 where Heya can sign the account in again: a ChatGPT account of heya's own.
func (a *App) aiOfferRelogin(row *aiProviderRow, old *heyaapi.Account, accounts appstate.AccountsView) {
	if old != nil && old.Kind == "chatgpt" && !old.Local {
		account := *old
		row.relogin = func() {
			a.confirmAccount(account, "login", locales.AisSignInAgain(), locales.AisSignInDetail(), locales.AisSignIn())
		}
		row.busy = row.busy || accounts.Working != ""
	}
}

// aiSeatFailure says whether one of the 号's seats failed its last job (heya
// lists them), and the first error label the seat status gives for them (""
// when none does).
func aiSeatFailure(failedSeats []string, seats *heyaapi.SeatStatusResponse) (failed bool, label string) {
	for _, name := range failedSeats {
		failed = true
		if seats == nil || label != "" {
			continue
		}
		for _, seat := range seats.Seats {
			if seat.Name == name && seat.Error != nil {
				label = strings.TrimSpace(*seat.Error)
				break
			}
		}
	}
	return failed, label
}

// aiSeatProblem says a seat's error label for the row, and whether it is a
// sign-in failure: 401 or 403, or heya's kind saying so (auth, 登录失效,
// Signed out). A 5xx is 服务暂时不可用, 429 too many requests; any other label
// is said as it is, none is 出错了.
func aiSeatProblem(label string) (text string, auth bool) {
	if label == "" {
		return locales.AiProvidersSeatErrorPlain(), false
	}
	lower := strings.ToLower(label)
	if label == "401" || label == "403" {
		return "", true
	}
	for _, word := range []string{"auth", "unauthori", "forbidden", "login", "sign", "登录"} { // l10n:content words matched in heya's label, not shown
		if strings.Contains(lower, word) {
			return "", true
		}
	}
	if len(label) == 3 && strings.Trim(label, "0123456789") == "" {
		switch {
		case label == "429":
			return locales.AiProvidersRateLimited(label), false
		case label[0] == '5':
			return locales.AiProvidersServiceDown(label), false
		}
	}
	return locales.AiProvidersSeatError(label), false
}

// refreshProviders reads API provider and the provider list (the segment opened,
// Settings opened on it).
func (a *App) refreshProviders() {
	ctx := a.context()
	a.run(func() { a.state.RefreshProviders(ctx) })
}

const (
	aiQuotaWidth  = 168
	aiSwitchWidth = 48
)

// aiProviderMark is a provider's tile: its name's first letter.
func aiProviderMark(c *ui.Context, name string, off bool) {
	p := kit.Colors(c.Theme().Dark)
	first, _ := utf8.DecodeRuneInString(name)
	ink := p.Ink2
	if off {
		ink = p.Ink3
	}
	ui.Box(c).Size(24, 24).Shrink(0).Radius(kit.RadiusControl).Background(p.Card2).Border(1, p.Line).Children(func() {
		ui.Text(c, string(unicode.ToUpper(first))).FontSize(kit.FontCaption).Bold().TextColor(ink).Margin(ui.Auto)
	})
}

// aiProviderRow draws one row: the tile, the name with its billing, the line
// on how it is (red when in trouble, grey when off), the quota, the switch
// and the details entry.
func (a *App) aiProviderRow(c *ui.Context, row aiProviderRow) {
	p := kit.Colors(c.Theme().Dark)
	name, line := p.InkStrong, p.Ink2
	if row.off {
		name, line = p.Ink3, p.Ink3
	}
	face := ui.Row(c).FillWidth().Gap(12).Padding(12, 16).AlignItems(ui.Center)
	// The one just added, or the one 用已有的 pointed at (添加供应商).
	if row.kind == providerMagpie && row.id != "" && row.id == a.aiAdd.chosen {
		face.Background(p.AccentSoft)
	}
	face.Children(func() {
		aiProviderMark(c, row.name, row.off)
		ui.Column(c).Grow(1).Shrink(1).Basis(0).Gap(4).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, row.name).FontSize(kit.FontBody).Bold().TextColor(name).SingleLine()
				kit.Tag(c, aiBillingLabel(row))
			})
			if row.problem == "" && !row.off && row.status == "" && row.deviceStatus == "" && row.locked == "" && !row.signedIn && row.sync == nil {
				return // nothing known to say: the name alone, no empty line
			}
			if row.problem != "" || row.off || row.status != "" || row.signedIn {
				ui.Row(c).Gap(6).AlignItems(ui.Center).FillWidth().Children(func() {
					switch {
					case row.problem != "":
						ui.Text(c, row.problem).FontSize(kit.FontBody).TextColor(p.Danger).LineHeight(1.4).Pretty().Shrink(1)
						if row.relogin != nil && kit.CompactOutlineButton(c, locales.AisSignInAgain()).Label(locales.AisSignInSource(row.name)).TextColor(p.Accent).Disabled(row.busy).Clicked() && !row.busy {
							row.relogin()
						}
					case row.off && row.locked != "":
						// Off and not to be turned on here: the line under says why, not 随时可以打开.
						ui.Text(c, locales.AiProvidersOffHere()).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).Pretty().Shrink(1)
					case row.off:
						ui.Text(c, locales.AiProvidersOff()).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).Pretty().Shrink(1)
					case row.signedIn:
						// Signed in (第 2 屏): a green dot, 已登录 · the models.
						text := locales.AiProvidersSignedIn()
						if row.status != "" {
							text = locales.AiProvidersSignedInWith(row.status)
						}
						ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Online)
						ui.Text(c, text).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).SingleLine().Shrink(1)
					default:
						ui.Text(c, row.status).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).SingleLine().Shrink(1)
					}
				})
			}
			if row.deviceStatus != "" {
				ui.Text(c, row.deviceStatus).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).Pretty()
			}
			if row.sync != nil {
				a.aiProviderSyncLine(c, *row.sync, !row.hintOnly)
			}
			// Why the switch is grey, on a line of its own.
			if row.locked != "" {
				ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
					ui.Text(c, row.locked).FontSize(kit.FontBody).TextColor(line).LineHeight(1.4).Pretty().Shrink(1)
					// The tool's switch is under 未启用 there, folded (老板  找了两回): go there with it open.
					if row.openAgents != nil && kit.CompactOutlineButton(c, locales.AiProvidersGoTurnOn()).Label(locales.AiProvidersGoTurnOnLabel(row.name)).TextColor(p.Accent).Clicked() {
						row.openAgents()
					}
				})
			}
		})
		if row.hintOnly {
			if row.login != nil && kit.CompactOutlineButton(c, locales.AisSignIn()).Label(locales.AiSyncLogin(row.name)).Disabled(row.busy).Clicked() && !row.busy {
				row.login()
			}
			return
		}
		ui.Column(c).Width(aiQuotaWidth).Shrink(0).Gap(4).Children(func() { a.aiProviderQuota(c, row) })
		ui.Row(c).Width(aiSwitchWidth).Shrink(0).Children(func() {
			on := !row.off
			sw := ui.Switch(c, &on).Label(locales.AiProvidersToggle(row.name)).Disabled(row.toggle == nil || row.busy)
			if row.toggle != nil {
				toggle := row.toggle
				sw.OnChange(func() { toggle(on) })
			}
		})
		// A API provider provider's details ( 第②b4步), a subscription's (第②b6步);
		// the old keys' come later. A free source has none.
		if row.kind == providerFree {
			ui.Box(c).Width(28).Shrink(0)
		} else if kit.IconButton(c, iconChevron, locales.AiProvidersDetails(row.name)).Shrink(0).Clicked() {
			switch row.kind {
			case providerMagpie:
				a.openAIDetail(row.id)
			case providerSubscription:
				a.openAISubscriptionDetail(row.id)
			}
		}
	})
}

// aiBillingLabel is the row's tag: 订阅, 按量付费 or 免费, as heya says it is
// billed; from an older heya that does not say, by the kind of row.
func aiBillingLabel(row aiProviderRow) string {
	if row.billing == "free" || row.billing == "" && row.kind == providerFree {
		return locales.AiProvidersFree()
	}
	subscription := row.kind == providerSubscription
	if row.billing != "" {
		subscription = row.billing == "subscription"
	}
	if subscription {
		return locales.AiProvidersSubscription()
	}
	return locales.AiProvidersMetered()
}

// aiProviderQuota is a subscription's week: 本周已用 N%, a thin bar and when it
// resets, in this Mac's time zone. Without a week window only the reset time
// it has; a provider by key shows nothing (: no balance in the list).
func (a *App) aiProviderQuota(c *ui.Context, row aiProviderRow) {
	p := kit.Colors(c.Theme().Dark)
	if row.week != nil {
		quota := *row.week
		ui.Text(c, locales.AgentsWeekUsed(fmt.Sprintf("%.0f", quota.Used))).FontSize(kit.FontBody).TextColor(p.Ink)
		used := float32(math.Max(0, math.Min(100, quota.Used)) / 100)
		ui.Row(c).FillWidth().Height(4).Radius(2).Background(p.Card2).Children(func() {
			if used > 0 {
				ui.Box(c).Width(used * aiQuotaWidth).Height(4).Radius(2).Background(p.Accent)
			}
		})
		if quota.ResetsAt != nil && time.UnixMilli(*quota.ResetsAt).After(a.now()) {
			ui.Text(c, quotaResetLabel(*quota.ResetsAt)).FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
		return
	}
	if row.resetsAt != nil {
		ui.Text(c, quotaResetLabel(*row.resetsAt)).FontSize(kit.FontCaption).TextColor(p.Ink3)
	}
}

// quotaResetLabel is 「周四 08:00 重置」 in this Mac's time zone.
func quotaResetLabel(ms int64) string {
	at := time.UnixMilli(ms).In(time.Local)
	days := []string{locales.AgentsSunday(), locales.AgentsMonday(), locales.AgentsTuesday(), locales.AgentsWednesday(), locales.AgentsThursday(), locales.AgentsFriday(), locales.AgentsSaturday()}
	return locales.AgentsResetAt(days[at.Weekday()], at.Format("15:04"))
}

// aiProvidersEmpty is the card when there is no provider at all (第 1 屏);
// true when its 添加供应商 was clicked.
// aiLocalFound lists the Claude Code and Codex Heya found on this Mac, each
// with 加入 when it can be added as it is (accountLocalCLIs' rules).
func (a *App) aiLocalFound(c *ui.Context, clis []heyaapi.LocalCLI, title, note string, busy bool) {
	var found []heyaapi.LocalCLI
	for _, cli := range clis {
		if cli.Found {
			found = append(found, cli)
		}
	}
	if len(found) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(4).Margin(8, 0, 0, 0).Children(func() {
		ui.Text(c, title).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
		ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	})
	kit.NavGroup(c, func() {
		for i, cli := range found {
			if i > 0 {
				kit.NavRule(c)
			}
			status, ready := localCLIStatus(cli)
			ui.Row(c).FillWidth().Gap(12).Padding(12, 16).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(24, 24).Shrink(0).Radius(kit.RadiusControl).Background(p.Card2).Border(1, p.Line).Children(func() {
					ui.Icon(c, kit.IconTerminal).FontSize(13).TextColor(p.Ink2).Margin(ui.Auto)
				})
				ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
					ui.Text(c, strings.TrimSpace(cli.CLI+" "+cli.Version)).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
					ui.Text(c, status).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
				})
				if ready && kit.OutlineButton(c, locales.AccountsLocalAdd()).Label(locales.AccountsLocalAddCLI(cli.CLI)).Disabled(busy).Clicked() && !busy {
					a.addLocalCLI(cli)
				}
			})
		}
	})
}
