package main

import (
	"slices"
	"strconv"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI → 添加供应商 ( 第②b3步, 设计稿第 4 屏): a dialog in two
// steps. First the presets, grouped as API provider groups them (relays their own
// group), with a search and 自定义地址; then the form: the key, never shown,
// and which Agents get it. heya tests the key before it keeps anything: a
// failure leaves the dialog open with heya's own words.
//
// The key lives in aiAddForm.key only, until 试一下并添加 hands it to heya and
// empties the field; closing the dialog empties it too.

type aiAddForm struct {
	inline  bool
	onAdded func(heyaapi.AddedAIProvider)
	open    bool
	custom  bool
	preset  *heyaapi.AIPresetItem // the one picked; nil on the first step and for a custom one
	search  string
	more    map[string]bool // groups shown whole
	presets []heyaapi.AIPresetGroup
	loaded  bool
	readErr error

	name, anthropic, responses, chat string
	key                              string
	claude, codex                    bool
	// could is which Agents could be ticked last frame (a custom one's
	// addresses decide), so one that becomes possible starts ticked.
	could [2]bool

	busy    bool
	failure error
	// request tells a late answer from a dialog closed or opened again.
	request *int
	// chosen is the provider 用已有的 or a new add points at in the list.
	chosen string
}

var (
	iconSearch = kit.Svg(`<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>`)
	iconX      = kit.Svg(`<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`)
)

const (
	aiAddWidth     = 552 // the spec's dlg-m
	aiAddGroupSize = 9   // tiles a group shows before 还有 N 家
)

// openAIAdd opens the dialog on its first step and reads the presets.
func (a *App) openAIAdd() {
	chosen := a.aiAdd.chosen
	a.aiAdd = aiAddForm{open: true, more: map[string]bool{}, chosen: chosen, request: new(int)}
	a.loadAIPresets()
	// 用订阅登录 says when this Mac has its Claude sign-in already: the accounts, read fresh.
	if a.state != nil {
		a.refreshAIAddAccounts()
	}
}

// closeAIAdd shuts it, forgetting the key and whatever was typed.
func (a *App) closeAIAdd() {
	chosen := a.aiAdd.chosen
	a.aiAdd = aiAddForm{chosen: chosen}
}

func (a *App) loadAIPresets() {
	f := &a.aiAdd
	request, ctx := f.request, a.context()
	a.run(func() {
		groups, err := a.state.AIPresets(ctx)
		a.uiUpdate(func() {
			if f := &a.aiAdd; f.request == request {
				f.presets, f.readErr, f.loaded = groups, err, true
			}
		})
		a.stateChanged()
	})
}

// aiAddAgents are the Agents the form may tick: a preset's own (both when
// heya does not know), or by a custom one's addresses.
func (f *aiAddForm) agentsAllowed() (claude, codex bool) {
	if f.custom {
		return validAddress(f.anthropic), validAddress(f.responses)
	}
	if f.preset == nil {
		return false, false
	}
	if f.preset.Agents == nil {
		return true, true
	}
	return slices.Contains(*f.preset.Agents, "claude"), slices.Contains(*f.preset.Agents, "codex")
}

func validAddress(text string) bool {
	text = strings.TrimSpace(text)
	return (strings.HasPrefix(text, "https://") || strings.HasPrefix(text, "http://")) && len(text) > len("https://") && !strings.ContainsAny(text, " \t")
}

// ready says the form can be sent.
func (f *aiAddForm) ready() bool {
	if strings.TrimSpace(f.key) == "" || !(f.claude || f.codex) {
		return false
	}
	if !f.custom {
		return f.preset != nil
	}
	addresses := []string{f.anthropic, f.responses, f.chat}
	some := false
	for _, address := range addresses {
		if strings.TrimSpace(address) == "" {
			continue
		}
		if !validAddress(address) {
			return false
		}
		some = true
	}
	return some && strings.TrimSpace(f.name) != ""
}

// submitAIAdd hands the form to heya and empties the key at once.
func (a *App) submitAIAdd() {
	f := &a.aiAdd
	provider := heyaapi.NewAIProvider{Key: strings.TrimSpace(f.key)}
	f.key = ""
	if f.claude {
		provider.Agents = append(provider.Agents, "claude")
	}
	if f.codex {
		provider.Agents = append(provider.Agents, "codex")
	}
	if f.custom {
		provider.Custom = &heyaapi.AICustomProvider{Name: strings.TrimSpace(f.name), Anthropic: strings.TrimSpace(f.anthropic),
			Responses: strings.TrimSpace(f.responses), Chat: strings.TrimSpace(f.chat)}
	} else {
		provider.Preset = f.preset.ID
	}
	f.busy, f.failure = true, nil
	request, ctx := f.request, a.context()
	a.run(func() {
		added, err := a.state.AddProvider(ctx, provider)
		provider.Key = ""
		a.uiUpdate(func() {
			f := &a.aiAdd
			if f.request != request {
				return
			}
			f.busy = false
			if err != nil {
				f.failure = err
				return
			}
			a.aiAdd.chosen = added.ID
			done := f.onAdded
			a.closeAIAdd()
			if done != nil {
				done(added)
			}
		})
		a.stateChanged()
	})
}

// useExistingProvider closes the dialog and points at the provider heya said
// is there already.
func (a *App) useExistingProvider(id string) {
	a.aiAdd.chosen = id
	done := a.aiAdd.onAdded
	a.closeAIAdd()
	if done == nil {
		a.refreshProviders()
		return
	}
	ctx := a.context()
	a.run(func() {
		a.state.RefreshProviders(ctx)
		a.state.RefreshAgents(ctx)
		added := heyaapi.AddedAIProvider{ID: id}
		if list := a.state.ProvidersView().List; list != nil {
			for _, provider := range list.Providers {
				if provider.ID == id {
					for _, bound := range provider.Bound {
						added.Accounts = append(added.Accounts, bound.Account)
					}
				}
			}
		}
		a.uiUpdate(func() { done(added) })
	})
}

// aiAddModal draws the dialog while it is open.
func (a *App) aiAddModal(c *ui.Context) {
	f := &a.aiAdd
	if !f.open || f.inline {
		return
	}
	kit.ThemedDialog(c, &f.open, func(panel ui.Element) {
		panel.Label(locales.AiAddTitle())
		ui.Column(c).Width(aiAddWidth).Gap(12).Children(func() {
			if f.custom || f.preset != nil {
				a.aiAddFormStep(c)
			} else {
				a.aiAddPickStep(c)
			}
		})
	})
	if !f.open {
		a.closeAIAdd()
	}
}

// aiAddHeader is the dialog's top line: back (on the form), the title and ×.
func (a *App) aiAddHeader(c *ui.Context, back bool, title func()) {
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		if back && !a.aiAdd.inline && kit.IconButton(c, kit.IconBack, locales.AiAddBack()).Disabled(a.aiAdd.busy).Clicked() && !a.aiAdd.busy {
			f := &a.aiAdd
			f.preset, f.custom, f.key, f.failure = nil, false, "", nil
		}
		ui.Row(c).Grow(1).Shrink(1).Gap(8).AlignItems(ui.Center).Children(title)
		if kit.IconButton(c, iconX, locales.CommonClose()).Clicked() {
			a.aiAdd.open = false
		}
	})
}

func aiAddTitleText(c *ui.Context, text string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, text).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).SingleLine().Shrink(1)
}

// aiAddPickStep shows search, 自定义地址 and the preset groups.
func (a *App) aiAddPickStep(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.aiAdd
	a.aiAddHeader(c, false, func() { aiAddTitleText(c, locales.AiAddTitle()) })
	ui.Text(c, locales.AiAddNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Row(c).Grow(1).Shrink(1).Gap(6).AlignItems(ui.Center).Padding(0, 0, 0, 8).Radius(kit.RadiusControl).
			Border(1, p.ButtonLine).Background(p.Card).Children(func() {
			ui.Icon(c, iconSearch).FontSize(14).TextColor(p.Ink3)
			kit.FieldInput(c, &f.search, locales.AiAddSearch()).Label(locales.AiAddSearch()).Border(0, ui.Color{}).Background(ui.Color{}).Padding(8, 8, 8, 0).Grow(1)
		})
		if kit.OutlineButton(c, locales.AiAddCustom()).Shrink(0).Clicked() {
			f.custom, f.claude, f.codex, f.could, f.failure = true, false, false, [2]bool{}, nil
		}
	})
	query := strings.ToLower(strings.TrimSpace(f.search))
	// 用订阅登录 first (第 4 屏): it needs no API provider, so it shows while the presets load.
	subs := a.aiSubscriptionGroup(c, query)
	if !f.loaded {
		kit.TeamText(c, locales.AiAddLoading())
		return
	}
	if f.readErr != nil {
		_, message, _ := appstate.ProviderFailure(f.readErr)
		kit.ErrorRowWith(c, message, "", func() {
			if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
				f.loaded = false
				a.loadAIPresets()
			}
		})
		return
	}
	shown := subs
	// 用 API key over the groups billed by use; 本地模型 last, on its own.
	groups := slices.Clone(f.presets)
	slices.SortStableFunc(groups, func(x, y heyaapi.AIPresetGroup) int { return cmpBool(x.ID == "local", y.ID == "local") })
	keyed := false
	ui.Scroll(c).MaxHeight(420).FillWidth().Children(func() {
		ui.Column(c).FillWidth().Gap(16).Padding(0, 2, 2, 0).Children(func() {
			for _, group := range groups {
				var items []heyaapi.AIPresetItem
				for _, item := range group.Items {
					if query == "" || strings.Contains(strings.ToLower(item.Name), query) || strings.Contains(strings.ToLower(item.ID), query) {
						items = append(items, item)
					}
				}
				if len(items) == 0 {
					continue
				}
				shown += len(items)
				if group.ID != "local" && !keyed {
					keyed = true
					aiAddSectionHeading(c, locales.AiAddKeyTitle(), locales.AiAddKeyNote())
				}
				a.aiPresetGroup(c, group, items, query != "")
			}
		})
	})
	if shown == 0 && query != "" {
		ui.Text(c, locales.AiAddNoMatch(strings.TrimSpace(f.search))).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	}
}

func cmpBool(x, y bool) int {
	switch {
	case x == y:
		return 0
	case x:
		return 1
	}
	return -1
}

// aiAddSectionHeading is a heading over groups: its name and how it bills.
func aiAddSectionHeading(c *ui.Context, title, note string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Baseline).Children(func() {
		ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2)
	})
}

// aiSubscription is one way in by an official tool's own sign-in: no key, nothing billed by use.
type aiSubscription struct {
	name, line string
	tip        string // the whole of it, on hover
	off        bool   // greyed, its line saying why
	pick       func()
}

// aiSubscriptionGroup is 用订阅登录 (第 4 屏): Claude Code (this Mac's one Claude sign-in,: a
// second is not offered), Codex (a ChatGPT sign-in, on the Agent page's add panel) and Gemini CLI, which Heya cannot
// run yet (no runner for it), greyed with why. The search filters it as it does the presets; it returns how many it
// showed.
func (a *App) aiSubscriptionGroup(c *ui.Context, query string) int {
	p := kit.Colors(c.Theme().Dark)
	subs := []aiSubscription{a.aiClaudeSubscription(),
		{name: "Codex", line: locales.AiAddSubCodex(), tip: locales.AiAddSubCodexTip(), pick: a.aiAddChatGPT},
		{name: "Gemini CLI", line: locales.AiAddSubGeminiOff(), tip: locales.AiAddSubGeminiTip(), off: true}}
	subs = slices.DeleteFunc(subs, func(s aiSubscription) bool {
		return query != "" && !strings.Contains(strings.ToLower(s.name+" "+s.line+" "+s.tip), query)
	})
	if len(subs) == 0 {
		return 0
	}
	ui.Column(c).FillWidth().Gap(8).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, locales.AiAddSubTitle()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			ui.Text(c, strconv.Itoa(len(subs))).FontSize(kit.FontBody).TextColor(p.Ink2)
			ui.Text(c, locales.AiAddSubNote()).FontSize(kit.FontBody).TextColor(p.Ink2)
		})
		// An older list is used, said to be maybe out of date, with 重试; none read: the Claude tile says so.
		a.accountsReadNote(c, a.state.AccountsView(), false)
		ui.Grid(c).Columns(3).Gap(8).FillWidth().Children(func() {
			for _, s := range subs {
				tile := kit.InsetRing(ui.ButtonBase(c).Label(s.name).Tooltip(s.tip), kit.RadiusBox).
					Padding(8, 12).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).MinWidth(0).Disabled(s.off)
				if tile.Hovered() && !s.off {
					tile.Background(p.Hover)
				}
				name := p.InkStrong
				if s.off {
					name = p.Ink3
				}
				tile.Children(func() {
					ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
						aiProviderMark(c, s.name, false)
						ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
							ui.Text(c, s.name).FontSize(kit.FontBody).TextColor(name).SingleLine()
							ui.Text(c, s.line).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
						})
					})
				})
				if tile.Clicked() && !s.off && s.pick != nil {
					s.pick()
				}
			}
		})
	})
	return len(subs)
}

// aiClaudeSubscription is the Claude Code tile, by this Mac's own Claude Code as heya found it (`claude auth status`,
// setup/local-cli.ts; the Agent page's 这台 Mac 上发现). Review: the account is added only onto a sign-in
// that is there; Heya runs no Claude login itself (that is the terminal's `claude auth login`), so otherwise the tile
// says how and writes nothing.
//   - added and signed in: greyed 已加 (one Claude sign-in a Mac);
//   - added, signed out or not known: 重新登录, which says how;
//   - not added, signed in: 加入, asked first, by the Agent page's own 加入 (addLocalCLI);
//   - not added otherwise (signed out, too old, not found): says to sign in first.
func (a *App) aiClaudeSubscription() aiSubscription {
	return a.claudeSubscriptionOf(a.state.AccountsView())
}

// claudeSubscriptionOf is the one judgement of this Mac's Claude sign-in, for the dialog's tile and the Agent
// segment's Claude 订阅 button, from the accounts as read.
func (a *App) claudeSubscriptionOf(view appstate.AccountsView) aiSubscription {
	s := aiSubscription{name: "Claude Code", line: locales.AiAddSubLooking(), tip: locales.AiAddSubClaudeTip(), off: true}
	list := view.List
	if list == nil && view.ReadFailed {
		// Not read at all: says so, and the tile reads again; while it does, 正在重试… and greyed.
		if view.Reading {
			s.line = locales.AiAddSubRetrying()
			return s
		}
		s.off, s.line, s.tip, s.pick = false, locales.AiAddSubReadFailed(), locales.AiAddSubReadFailed(), a.retryAIAddAccounts
		return s
	}
	if list == nil {
		return s
	}
	var cli *heyaapi.LocalCLI
	for i := range list.Local {
		if list.Local[i].Kind == "claude" {
			cli = &list.Local[i]
		}
	}
	signedIn := cli != nil && cli.SignedIn != nil && *cli.SignedIn
	switch {
	case list.ClaudeTaken && signedIn:
		s.line, s.tip = locales.AiAddSubClaudeTaken(), locales.AiAddSubClaudeTakenTip()
	case list.ClaudeTaken:
		s.off, s.line, s.tip, s.pick = false, locales.AiAddSubClaudeRelogin(), locales.AiAddSubClaudeLoginHow(), a.aiClaudeLoginHow
	case cli != nil && cli.Found:
		if status, ready := localCLIStatus(*cli); ready {
			found := *cli
			s.off, s.line, s.pick = false, locales.AiAddSubClaudeReady(), func() { a.aiAddClaude(found) }
		} else {
			s.off, s.line, s.tip, s.pick = false, status, locales.AiAddSubClaudeLoginHow(), a.aiClaudeLoginHow
		}
	default:
		s.off, s.line, s.tip, s.pick = false, locales.AiAddSubClaudeMissing(), locales.AiAddSubClaudeLoginHow(), a.aiClaudeLoginHow
	}
	return s
}

// refreshAIAddAccounts reads this Mac's accounts again when the dialog opens.
func (a *App) refreshAIAddAccounts() {
	ctx := a.context()
	a.run(func() { a.state.RefreshAccounts(ctx); a.stateChanged() })
}

// accountsReadNote says, with 重试, that this Mac's accounts were not read, the same for the 添加供应商
// dialog and the Agent segment: an older list is shown → 没查到最新的登录，下面可能不是最新; none at all (first: the
// caller has no other place saying it) → 没查到这台电脑的登录. While a read is under way 重试 says 正在重试… and is greyed.
func (a *App) accountsReadNote(c *ui.Context, view appstate.AccountsView, first bool) {
	if !view.ReadFailed || view.List == nil && !first {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	text := locales.AiAddSubStale()
	if view.List == nil {
		text = locales.AiAddSubReadFailedShort()
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3)
		label := locales.CommonRetry()
		if view.Reading {
			label = locales.AiAddSubRetrying()
		}
		if kit.CompactOutlineButton(c, label).Disabled(view.Reading).Clicked() && !view.Reading {
			a.retryAIAddAccounts()
		}
	})
}

// retryAIAddAccounts is the dialog's 重试: one read at a time (a click while one is under way does nothing).
func (a *App) retryAIAddAccounts() {
	ctx := a.context()
	a.run(func() { a.state.RetryAccounts(ctx); a.stateChanged() })
}

// aiAddClaude adds the Claude Code signed in on this Mac (asked first), by the Agent page's 加入; the dialog closes
// onto the Agent segment, where the account shows.
func (a *App) aiAddClaude(cli heyaapi.LocalCLI) {
	a.closeAIAdd()
	a.agentsSeg, a.agentsTool = agentSegAgents, ""
	a.run(func() {
		if a.confirm(locales.AccountsAddClaude(), locales.AiAddSubClaudeAddDetail(), "", locales.CommonAdd()) {
			a.addLocalCLI(cli)
		}
	})
}

// aiClaudeLoginHow says how to sign Claude Code in (in the terminal; Heya runs no login of its own), writing nothing.
func (a *App) aiClaudeLoginHow() {
	a.run(func() {
		a.confirm(locales.AiAddSubClaudeLoginTitle(), locales.AiAddSubClaudeLoginHow(), "", locales.CloudGotIt())
	})
}

// aiAddChatGPT opens the ChatGPT sign-in form (its name, then the browser) on the Agent segment's add panel, with no
// tool's details open over it (: those draw in place of the list and its panel).
func (a *App) aiAddChatGPT() {
	a.closeAIAdd()
	a.agentsSeg, a.agentsAdding, a.agentsTool = agentSegAgents, true, ""
	a.accountForm.chatgpt, a.accountForm.api.open = true, false
}

// aiPresetGroupLabel says a group's heading; heya passes the preset group’s English id.
func aiPresetGroupLabel(group heyaapi.AIPresetGroup) string {
	switch group.ID {
	case "vendors":
		return locales.AiAddGroupVendors()
	case "relays":
		return locales.AiAddGroupRelays()
	case "local":
		return locales.AiAddGroupLocal()
	}
	return group.Label
}

// aiPresetGroup is one group: its heading and count, a grid of three
// columns and 还有 N 家 when it is long (all of it while searching).
func (a *App) aiPresetGroup(c *ui.Context, group heyaapi.AIPresetGroup, items []heyaapi.AIPresetItem, searching bool) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.aiAdd
	whole := searching || f.more[group.ID] || len(items) <= aiAddGroupSize
	ui.Column(c).FillWidth().Gap(8).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, aiPresetGroupLabel(group)).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			ui.Text(c, strconv.Itoa(len(items))).FontSize(kit.FontBody).TextColor(p.Ink2)
			if group.ID == "local" {
				ui.Text(c, locales.AiAddLocalNote()).FontSize(kit.FontBody).TextColor(p.Ink2)
			}
		})
		ui.Grid(c).Columns(3).Gap(8).FillWidth().Children(func() {
			for i, item := range items {
				if !whole && i >= aiAddGroupSize {
					break
				}
				if aiPresetTile(c, item) {
					picked := item
					f.preset, f.custom, f.failure = &picked, false, nil
					f.claude, f.codex = f.agentsAllowed()
				}
			}
		})
		if len(items) > aiAddGroupSize && !searching {
			label := locales.AiAddMore(len(items) - aiAddGroupSize)
			if f.more[group.ID] {
				label = locales.AiAddLess()
			}
			if kit.AccentTextButton(c, label).AlignSelf(ui.Start).Clicked() {
				f.more[group.ID] = !f.more[group.ID]
			}
		}
	})
}

// aiPresetAgents is the tile's second line: the Agents it can serve, or
// 添加后确认 when heya does not know.
func aiPresetAgents(item heyaapi.AIPresetItem) string {
	if item.Agents == nil {
		return locales.AiAddAgentsUnknown()
	}
	names := make([]string, 0, len(*item.Agents))
	for _, agent := range *item.Agents {
		names = append(names, aiAgentName(agent))
	}
	return strings.Join(names, locales.CommonListSeparator())
}

// aiPresetTile is one preset in the grid; true when it was picked.
func aiPresetTile(c *ui.Context, item heyaapi.AIPresetItem) bool {
	p := kit.Colors(c.Theme().Dark)
	agents := aiPresetAgents(item)
	tile := kit.InsetRing(ui.ButtonBase(c).Label(item.Name).Tooltip(locales.AiProvidersForAgents(agents)), kit.RadiusBox).
		Padding(8, 12).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).MinWidth(0)
	if tile.Hovered() {
		tile.Background(p.Hover)
	}
	tile.Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
			aiProviderMark(c, item.Name, false)
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
				ui.Text(c, item.Name).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
				ui.Text(c, agents).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			})
		})
	})
	return tile.Clicked()
}

// aiAddField is a label over its field, as the spec's form (.fl).
func aiAddField(c *ui.Context, label string, field func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(6).Children(func() {
		ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2)
		field()
	})
}

// aiAddFormStep is the second step: a custom one's name and addresses, the
// key, the Agents, heya's answer when it failed, and 试一下并添加.
func (a *App) aiAddFormStep(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	f := &a.aiAdd
	busy := f.busy
	// Read before the header: its back button forgets the preset.
	custom, name := f.custom, ""
	if f.preset != nil {
		name = f.preset.Name
	}
	a.aiAddHeader(c, true, func() {
		if custom {
			aiAddTitleText(c, locales.AiAddCustom())
			return
		}
		aiProviderMark(c, name, false)
		aiAddTitleText(c, name)
	})
	if !f.custom && f.preset == nil {
		return // back to the presets, from the next frame
	}
	if f.custom {
		aiAddField(c, locales.AiAddName(), func() {
			kit.FieldInput(c, &f.name, locales.AiAddNameHint()).Label(locales.AiAddName()).FillWidth().Disabled(busy)
		})
		for _, address := range []struct {
			label string
			value *string
		}{{locales.AiAddAnthropic(), &f.anthropic}, {locales.AiAddResponses(), &f.responses}, {locales.AiAddChat(), &f.chat}} {
			aiAddField(c, address.label, func() {
				kit.FieldInput(c, address.value, "https://…").Label(address.label).FillWidth().Disabled(busy) // l10n:content an address's form
				if text := strings.TrimSpace(*address.value); text != "" && !validAddress(text) {
					ui.Text(c, locales.AiAddAddressBad()).FontSize(kit.FontBody).TextColor(p.Danger)
				}
			})
		}
		ui.Text(c, locales.AiAddAddressNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	}
	aiAddField(c, locales.AiAddKey(), func() {
		kit.FieldInput(c, &f.key, locales.AiAddKeyHint()).Password().Label(locales.AiAddKey()).FillWidth().Disabled(busy)
	})
	claude, codex := f.agentsAllowed()
	if f.custom {
		// One that just became possible starts ticked; one no longer possible is not.
		if claude && !f.could[0] {
			f.claude = true
		}
		if codex && !f.could[1] {
			f.codex = true
		}
		f.could = [2]bool{claude, codex}
	}
	f.claude, f.codex = f.claude && claude, f.codex && codex
	aiAddField(c, locales.AiAddAgents(), func() {
		ui.Row(c).Gap(16).AlignItems(ui.Center).Children(func() {
			for _, agent := range []struct {
				id      string
				allowed bool
				on      *bool
			}{{"claude", claude, &f.claude}, {"codex", codex, &f.codex}} {
				// A preset shows only the Agents it serves; a custom one both, the
				// one its addresses do not serve greyed.
				if !agent.allowed && !f.custom {
					continue
				}
				ui.Checkbox(c, agent.on, locales.AiAddForAgent(aiAgentName(agent.id))).Disabled(busy || !agent.allowed)
			}
		})
	})
	if f.failure != nil && !busy {
		code, message, existing := appstate.ProviderFailure(f.failure)
		kit.ErrorRowWith(c, message, "", func() {
			if code == "exists" && existing != "" && kit.OutlineButton(c, locales.AiAddUseExisting()).Shrink(0).Clicked() {
				a.useExistingProvider(existing)
			}
		})
	}
	ui.Row(c).FillWidth().Gap(8).Justify(ui.End).AlignItems(ui.Center).Padding(4, 0, 0, 0).Children(func() {
		if busy {
			a.spinner(c)
		}
		if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
			a.aiAdd.open = false
		}
		label := locales.AiAddTry()
		if busy {
			label = locales.AiAddTesting()
		}
		ok := !busy && f.ready()
		if kit.PrimaryButton(c, label).Disabled(!ok).Clicked() && ok {
			a.submitAIAdd()
		}
	})
}
