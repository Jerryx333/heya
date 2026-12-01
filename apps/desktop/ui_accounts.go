package main

import (
	"context"
	"fmt"
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// Settings' AI 账号 tab (/): one concept
// for the person, the accounts that do the work — a Claude subscription (one
// per Mac), ChatGPT subscriptions (each signed in on its own), relays and
// model makers' APIs. Each is a card; its seats, the account's uses, are
// listed in it. aiw stays out of sight. Every change is confirmed first, and
// heya restarts to take it once nothing would be cut off.

// accountForm is a relay's or a maker's API being added: the first-run
// guide's form (guideAPIForm) and its connection check, then heya keeps it.
// chatgpt is the ChatGPT one's panel (what to call it, then sign in), and
// renaming the card whose name is being changed (: two of a kind never
// look alike).
type accountForm struct {
	api     guideAPIForm
	apiName string
	testing bool
	line    string
	err     string

	chatgpt     bool
	chatgptName string

	renaming, renameText string
}

// Windows dispatches since  第 4 步; the backend still says when a heya cannot.
func (a *App) dispatchUnsupported() bool {
	list := a.state.AccountsView().List
	return list != nil && list.Dispatch != nil && list.Dispatch.State == "unsupported"
}

// dispatchCard asks once the accounts make two seats (decided):
// passing work between them needs a component Heya downloads on the word.
func (a *App) dispatchCard(c *ui.Context, d *heyaapi.AccountDispatch, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(8).Padding(14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		ui.Text(c, locales.AccountsHandoff()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		ui.Text(c, locales.AccountsHandoffDetail()).
			FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		switch d.State {
		case "running":
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				a.spinner(c)
				text := locales.AccountsDownloading()
				if d.Total > 0 {
					text = locales.AccountsDownloadProgress(fmt.Sprintf("%.1f", float64(d.Done)/1e6), fmt.Sprintf("%.1f", float64(d.Total)/1e6))
				}
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			return
		case "failed":
			kit.ErrorRow(c, d.Error)
		}
		label := locales.AccountsInstall()
		if d.State == "failed" {
			label = locales.CommonRetry()
		}
		if kit.PrimaryButton(c, label).Disabled(busy).Clicked() && !busy {
			ctx := a.context()
			a.run(func() { a.state.InstallDispatch(ctx) })
		}
	})
}

// confirmAccount asks first (criterion 4 of), then changes it.
func (a *App) confirmAccount(account heyaapi.Account, action, title, detail, yes string) {
	ctx := a.context()
	a.run(func() {
		ask := a.confirm
		if action == "remove" {
			ask = a.askDanger
		}
		if ask(title, detail, "", yes) {
			a.state.AccountAction(ctx, account.Name, action)
		}
	})
}

// accountAdd is the add panel's content (: the Agent page's ＋ 添加账号
// unfolds it): the three kinds. Claude 订阅 says and does what the 添加供应商 dialog's Claude tile does
// (aiClaudeSubscription, one judgement for both: 已登录 · 加入 / 登录有问题 · 重新登录 / not signed in or not found
// with how to sign in / already added): it adds the Claude Code sign-in there is, never a bare config.
func (a *App) accountAdd(c *ui.Context, view appstate.AccountsView, busy, signing bool) {
	list := view.List
	p := kit.Colors(c.Theme().Dark)
	f := &a.accountForm
	claude := a.claudeSubscriptionOf(view)
	ui.Column(c).FillWidth().Gap(10).Children(func() {
		a.accountLocalCLIs(c, list.Local, busy || signing)
		ui.Row(c).Gap(8).Wrap().Children(func() {
			if kit.OutlineButton(c, locales.AccountsChatGPT()).Disabled(busy || signing).Clicked() && !busy && !signing {
				f.chatgpt, f.api.open = !f.chatgpt, false
			}
			off := busy || claude.off || claude.pick == nil
			if kit.OutlineButton(c, locales.AccountsClaude()).Tooltip(claude.tip).Disabled(off).Clicked() && !off {
				claude.pick()
			}
			if kit.OutlineButton(c, locales.AccountsAPIKey()).Disabled(busy || f.testing).Clicked() && !busy {
				f.api.open, f.chatgpt = !f.api.open, false
				if f.api.agent == "" {
					f.api.agent = firstrun.Claude
				}
			}
		})
		ui.Text(c, locales.AccountsClaudeState(claude.line)).FontSize(kit.FontCaption).TextColor(p.Ink3)
		if f.chatgpt {
			a.accountChatGPTForm(c, busy || signing)
		}
		if f.api.open {
			a.accountAPIForm(c, busy)
		}
	})
}

// accountChatGPTForm: what to call it (blank: ChatGPT 订阅, numbered past the
// ones there are), then the browser sign-in; the account comes once it finished.
func (a *App) accountChatGPTForm(c *ui.Context, off bool) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.accountForm
	ui.Column(c).FillWidth().Gap(10).Padding(14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		accountRow(c, locales.AccountsName(), func() { kit.FieldInput(c, &f.chatgptName, locales.AccountsNameHint()).Grow(1).Disabled(off) })
		ui.Text(c, locales.AccountsChatGPTDetail()).
			FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		ui.Row(c).Gap(10).Children(func() {
			if kit.PrimaryButton(c, locales.AccountsSignIn()).Disabled(off).Clicked() && !off {
				label := strings.TrimSpace(f.chatgptName)
				f.chatgpt, f.chatgptName = false, ""
				ctx := a.context()
				a.run(func() { a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "chatgpt", Label: label}) })
			}
			if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
				f.chatgpt, f.chatgptName = false, ""
			}
		})
	})
}

// accountAPIForm: the guide's fields; 试一下并添加 checks the connection as the
// guide does and only then hands heya the key. The key is never shown.
func (a *App) accountAPIForm(c *ui.Context, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.accountForm
	off := busy || f.testing
	ui.Column(c).FillWidth().Gap(10).Padding(14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		accountRow(c, locales.AccountsUsedFor(), func() {
			for _, agent := range []firstrun.Agent{firstrun.Claude, firstrun.Codex, firstrun.Pi} {
				if pickChip(c, agent.Tool().Label, f.api.agent == agent).Disabled(off).Clicked() && !off {
					f.api.agent = agent
					// Makers' presets are Claude Code's addresses; Codex and pi take a relay's.
					if agent != firstrun.Claude {
						f.api.provider = ""
					}
				}
			}
		})
		if f.api.agent == firstrun.Claude {
			accountRow(c, locales.AccountsSource(), func() {
				ui.Row(c).Gap(6).Wrap().Grow(1).Children(func() {
					for _, provider := range firstrun.Providers {
						if pickChip(c, provider.Label, f.api.provider == provider.ID).Disabled(off).Clicked() && !off {
							f.api.provider = provider.ID
						}
					}
					if pickChip(c, locales.AccountsRelay(), f.api.provider == "").Disabled(off).Clicked() && !off {
						f.api.provider = ""
					}
				})
			})
		}
		if f.api.provider == "" {
			accountRow(c, locales.AccountsAddress(), func() { kit.FieldInput(c, &f.api.base, locales.AccountsAddressHint()).Grow(1).Disabled(off) })
		}
		accountRow(c, locales.AccountsName(), func() { kit.FieldInput(c, &f.apiName, locales.AccountsAPINameHint()).Grow(1).Disabled(off) })
		accountRow(c, locales.AccountsModel(), func() {
			hint := modelHint(&f.api)
			if f.api.agent == firstrun.Pi {
				hint = locales.AccountsPiModelHint()
			}
			kit.FieldInput(c, &f.api.model, hint).Grow(1).Disabled(off)
		})
		accountRow(c, locales.AccountsKey(), func() { kit.FieldInput(c, &f.api.key, locales.AccountsAPIKey()).Password().Grow(1).Disabled(off) })
		ui.Text(c, locales.AccountsKeyDetail()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		if f.testing {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				a.spinner(c)
				ui.Text(c, sayM1Text(f.line)).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
		}
		if f.err != "" && !f.testing {
			kit.ErrorRow(c, sayM1Text(f.err))
		}
		ui.Row(c).Gap(10).Children(func() {
			ready := strings.TrimSpace(f.api.key) != "" && (f.api.provider != "" || strings.TrimSpace(f.api.base) != "") &&
				f.api.choice().HasAccountModel()
			if kit.PrimaryButton(c, locales.AccountsTestAdd()).Disabled(off || !ready).Clicked() && !off && ready {
				a.testAccountAPI(f.api.choice(), strings.TrimSpace(f.apiName))
			}
			if !f.testing && kit.OutlineButton(c, locales.CommonCancel()).Label(locales.AccountsCancelAPI()).Clicked() {
				f.api, f.apiName, f.err = guideAPIForm{}, "", ""
			}
		})
	})
}

// testAccountAPI checks the choice off the UI thread, then adds it; the form
// (and the key in it) is cleared once heya has it.
func (a *App) testAccountAPI(choice firstrun.APIChoice, name string) {
	f := &a.accountForm
	f.testing, f.err, f.line = true, "", keepM1Text("accountsTesting", nil)
	ctx := a.context()
	a.run(func() {
		result, err := firstrun.ConnectAPI(ctx, choice, func(line string) {
			a.uiUpdate(func() { a.accountForm.line = line })
			a.stateChanged()
		})
		label := "中转服务" // l10n:content 新来源的持久化默认名字，之后按用户数据原样显示
		if provider, ok := firstrun.ProviderByID(choice.Provider); ok {
			label = provider.Label
		}
		if name != "" {
			label = name
		} else {
			label = freeAccountLabel(a.state.AccountsView().List, label)
		}
		if err == nil {
			a.state.AddAccount(ctx, heyaapi.NewAccount{Kind: "api", Label: label, Agent: string(choice.Agent), BaseURL: result.BaseURL, SmallModel: result.AccountModel(), Key: strings.TrimSpace(choice.Key)})
		}
		a.uiUpdate(func() {
			if err != nil {
				a.accountForm.testing, a.accountForm.err = false, err.Error()
				return
			}
			if a.state.AccountsView().Error == "" {
				f := &a.accountForm
				f.api, f.apiName, f.testing, f.err, f.line = guideAPIForm{}, "", false, "", ""
			} else {
				a.accountForm.testing = false
			}
		})
		a.stateChanged()
	})
}

// refreshAccounts reads the list when the tab opens.
func (a *App) refreshAccounts(ctx context.Context) { a.run(func() { a.state.RefreshAccounts(ctx) }) }

// accountRow is formRow with room for the English labels.
func accountRow(c *ui.Context, label string, field func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).Width(44)
		ui.Row(c).Gap(6).AlignItems(ui.Center).Grow(1).Children(field)
	})
}

// freeAccountLabel numbers a kind's own name past the ones there are (Kimi,
// Kimi 2…), as heya does for one with no name.
func freeAccountLabel(list *heyaapi.AccountsResponse, base string) string {
	taken := map[string]bool{}
	if list != nil {
		for _, account := range list.Accounts {
			taken[account.Label] = true
		}
	}
	label := base
	for n := 2; taken[label]; n++ {
		label = fmt.Sprintf("%s %d", base, n)
	}
	return label
}
