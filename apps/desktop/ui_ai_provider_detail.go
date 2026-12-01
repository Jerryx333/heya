package main

import (
	"slices"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI → a Heya provider's details ( 第②b4步, 设计稿第 6 屏):
// the 供应商 › name path back to the list, its switch and ⋯ menu (删除这个供应商
// last), the masked key with 换密钥 (a failed change a red row in it), the
// model list fetched on demand, the Agents that can use it, one switch each
//, and the addresses Heya gives it. No cards at the foot.
//
// A new key lives in aiProviderDetail.key only, until 验一下并换 hands it to
// heya and empties the field; leaving the page empties it too.

type aiProviderDetail struct {
	id string
	// sub: id is a subscription's /app/ais source (订阅详情), not Heya's.
	sub bool

	keyOpen bool
	key     string
	keyBusy bool
	keyErr  error
	keyDone bool

	models     []string
	modelsRead bool
	modelsBusy bool
	modelsErr  error

	// agentsWant is the ticks sent and not answered yet; nil when none.
	agentsWant []string
	agentsErr  error

	confirmingDelete bool
	deleting         bool
	deleteErr        error

	// request tells a late answer from a page left or opened again.
	request *int
}

// aiAgentsServed are the Agents a provider may be given, in their order.
var aiAgentsServed = []string{"claude", "codex"}

// aiAgentsListed are the rows of 能在哪些 Agent 里用: the ones served, then
// the direct one, which a Heya provider cannot serve yet (heya takes claude
// and codex only).
var aiAgentsListed = []string{"claude", "codex", "native-api"}

// openAIDetail shows a Heya provider's details in place of the list.
func (a *App) openAIDetail(id string) {
	a.aiDetail = aiProviderDetail{id: id, request: new(int)}
}

// closeAIDetail goes back to the list, forgetting the key and the rest.
func (a *App) closeAIDetail() { a.aiDetail = aiProviderDetail{} }

// aiDetailProvider is the provider whose details are open, nil when none is
// or the list does not have it.
func (a *App) aiDetailProvider(providers appstate.ProvidersView) *heyaapi.AIProvider {
	if a.aiDetail.id == "" || a.aiDetail.sub || providers.List == nil {
		return nil
	}
	for i := range providers.List.Providers {
		if providers.List.Providers[i].ID == a.aiDetail.id {
			return &providers.List.Providers[i]
		}
	}
	return nil
}

// aiProvidersBody is the 供应商 segment: a provider's details when one is
// open and in the list, the list otherwise. A provider gone from the list
// (removed elsewhere) closes its page.
func (a *App) aiProvidersBody(c *ui.Context, snapshot appstate.Snapshot) {
	providers := a.state.ProvidersView()
	if a.aiDetail.sub {
		if a.aiSubscriptionBody(c, snapshot) {
			return
		}
	} else if provider := a.aiDetailProvider(providers); provider != nil {
		aiPageBody(c, func() { a.aiProviderDetailPage(c, *provider, providers) })
		return
	}
	if a.aiDetail.id != "" && !a.aiDetail.sub && providers.List != nil {
		a.closeAIDetail()
	}
	aiPageBody(c, func() { a.aiProvidersSegment(c, snapshot) })
}

// providerOff says the provider is switched off: any account bound to it is.
func providerOff(provider heyaapi.AIProvider) bool {
	for _, bound := range provider.Bound {
		if bound.Disabled {
			return true
		}
	}
	return false
}

// aiProviderDetailPage is the body: the path with the switch and ⋯, what
// went wrong, the key, the models, the Agents and the addresses.
func (a *App) aiProviderDetailPage(c *ui.Context, provider heyaapi.AIProvider, providers appstate.ProvidersView) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
		if kit.AccentTextButton(c, locales.AiSegProviders()).FontSize(kit.FontBody).Label(locales.AiDetailBack()).Disabled(d.keyBusy).Clicked() && !d.keyBusy {
			a.closeAIDetail()
		}
		ui.Text(c, "›").TextColor(p.Ink3)
		aiProviderMark(c, provider.Name, providerOff(provider))
		ui.Text(c, provider.Name).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).SingleLine().Shrink(1)
		kit.Tag(c, locales.AiProvidersMetered())
		ui.Box(c).Grow(1)
		if d.deleting {
			a.spinner(c)
			ui.Text(c, locales.AiDetailDeleting()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		on := !providerOff(provider)
		id := provider.ID
		ui.Switch(c, &on).Label(locales.AiProvidersToggle(provider.Name)).Disabled(providers.Working != "" || d.deleting).OnChange(func() {
			ctx := a.context()
			a.run(func() { a.state.SetProviderDisabled(ctx, id, !on) })
		})
		a.aiDetailMenu(c, provider)
	})
	if providers.FailedID == provider.ID && providers.Failed != "" {
		kit.ErrorRow(c, providers.Failed)
	}
	if d.deleteErr != nil {
		_, message, _ := appstate.ProviderFailure(d.deleteErr)
		kit.ErrorRow(c, message)
	}
	a.aiDetailKey(c, provider)
	a.aiDetailModels(c, provider)
	a.aiDetailAgentsBlock(c, provider)
	aiDetailEndpoints(c, provider.Endpoints)
}

// aiDetailMenu is the ⋯ menu: 换密钥, 拉一次模型清单, and 删除这个供应商 last.
func (a *App) aiDetailMenu(c *ui.Context, provider heyaapi.AIProvider) {
	d := &a.aiDetail
	chip, open := a.agentCardMenu(c, "provider:"+provider.ID, locales.AiDetailMenu(provider.Name))
	kit.ChipMenu(c, chip, open, func() {
		if kit.AgentMenuItem(c, locales.AiDetailChangeKey(), locales.AiDetailChangeKey(), d.keyBusy || d.deleting) {
			*open = false
			d.keyOpen, d.keyDone = true, false
		}
		if kit.AgentMenuItem(c, locales.AiDetailFetchModels(), locales.AiDetailFetchModels(), d.modelsBusy || d.deleting) {
			*open = false
			a.fetchProviderModels(provider.ID)
		}
		// Red, as every menu's 删除 ( 细节普查 第 5 批).
		if kit.AgentMenuItemInk(c, locales.AiDetailDelete(), locales.AiDetailDeleteLabel(provider.Name), "", kit.Colors(c.Theme().Dark).Danger, d.confirmingDelete || d.deleting || d.keyBusy) {
			*open = false
			a.deleteProvider(provider)
		}
	})
}

// aiDetailHeading is a section's title, with a note under it when there is one.
func aiDetailHeading(c *ui.Context, title, note string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
		ui.Text(c, title).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
		if note != "" {
			ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		}
	})
}

// aiDetailKey is the key: masked, with 换密钥; open, a password field and
// 验一下并换, and heya's words under it when the new key did not pass.
func (a *App) aiDetailKey(c *ui.Context, provider heyaapi.AIProvider) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiDetailKey(), "")
		ui.Column(c).FillWidth().Gap(12).Padding(12, 16).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
			ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Center).Children(func() {
				masked := provider.KeyMasked
				if masked == "" {
					ui.Text(c, locales.AiDetailNoKey()).FontSize(kit.FontBody).TextColor(p.Ink3)
				} else {
					ui.Text(c, masked).FontSize(kit.FontBody).Font("monospace").TextColor(p.InkStrong).SingleLine()
				}
				if !d.keyOpen && kit.OutlineButton(c, locales.AiDetailChangeKey()).Disabled(d.deleting).Clicked() && !d.deleting {
					d.keyOpen, d.keyDone = true, false
				}
				ui.Box(c).Grow(1)
				ui.Text(c, locales.AiDetailKeyWhere()).FontSize(kit.FontBody).TextColor(p.Ink2).Shrink(1)
			})
			if d.keyOpen {
				a.aiDetailKeyForm(c, provider.ID)
			}
			if d.keyDone && !d.keyOpen {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Box(c).Size(6, 6).Radius(3).Background(p.Online)
					ui.Text(c, locales.AiDetailKeyChanged()).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
			}
		})
	})
}

// aiDetailKeyForm is the open 换密钥: the new key, 验一下并换 and 取消, then
// heya's answer when it failed.
func (a *App) aiDetailKeyForm(c *ui.Context, id string) {
	d := &a.aiDetail
	busy := d.keyBusy
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		kit.FieldInput(c, &d.key, locales.AiDetailNewKey()).Password().Label(locales.AiDetailNewKey()).Grow(1).Shrink(1).Disabled(busy)
		if busy {
			a.spinner(c)
		}
		label := locales.AiDetailTryKey()
		if busy {
			label = locales.AiDetailTryingKey()
		}
		ok := !busy && aiKeyReady(d.key)
		if kit.PrimaryButton(c, label).Shrink(0).Disabled(!ok).Clicked() && ok {
			a.changeProviderKey(id)
		}
		if kit.OutlineButton(c, locales.CommonCancel()).Shrink(0).Disabled(busy).Clicked() && !busy {
			d.keyOpen, d.key, d.keyErr = false, "", nil
		}
	})
	if d.keyErr != nil && !busy {
		_, message, _ := appstate.ProviderFailure(d.keyErr)
		kit.ErrorRowWith(c, message, locales.AiDetailKeyKept(), nil)
	}
}

// aiKeyReady says a typed key can be sent: something, without spaces inside
// (heya refuses those as invalid).
func aiKeyReady(key string) bool {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return false
	}
	for _, r := range trimmed {
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			return false
		}
	}
	return true
}

// changeProviderKey hands the new key to heya and empties the field at once.
func (a *App) changeProviderKey(id string) {
	d := &a.aiDetail
	key := strings.TrimSpace(d.key)
	d.key = ""
	d.keyBusy, d.keyErr, d.keyDone = true, nil, false
	request, ctx := d.request, a.context()
	a.run(func() {
		err := a.state.ChangeProviderKey(ctx, id, key)
		key = ""
		a.uiUpdate(func() {
			d := &a.aiDetail
			if d.request != request {
				return
			}
			d.keyBusy = false
			if err != nil {
				d.keyErr = err
				return
			}
			d.keyOpen, d.keyErr, d.keyDone = false, nil, true
		})
		a.stateChanged()
	})
}

// aiDetailModels is the models: 拉一次模型清单, then the ids heya got.
func (a *App) aiDetailModels(c *ui.Context, provider heyaapi.AIProvider) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		ui.Row(c).FillWidth().Gap(16).AlignItems(ui.End).Children(func() {
			aiDetailHeading(c, locales.AiDetailModels(), locales.AiDetailModelsNote(provider.Name))
			label := locales.AiDetailFetchModels()
			if d.modelsBusy {
				label = locales.AiDetailFetchingModels()
			}
			if kit.OutlineButton(c, label).Shrink(0).Disabled(d.modelsBusy || d.deleting).Clicked() && !d.modelsBusy && !d.deleting {
				a.fetchProviderModels(provider.ID)
			}
		})
		if d.modelsErr != nil && !d.modelsBusy {
			_, message, _ := appstate.ProviderFailure(d.modelsErr)
			kit.ErrorRow(c, message)
		}
		switch {
		case !d.modelsRead:
			ui.Text(c, locales.AiDetailModelsHint()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		case len(d.models) == 0:
			ui.Text(c, locales.AiDetailNoModels()).FontSize(kit.FontBody).TextColor(p.Ink2)
		default:
			kit.NavGroup(c, func() {
				for i, model := range d.models {
					if i > 0 {
						kit.NavRule(c)
					}
					ui.Row(c).FillWidth().Padding(8, 16).Children(func() {
						ui.Text(c, model).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Selectable()
					})
				}
			})
		}
	})
}

// fetchProviderModels has Heya fetch the list again; a failure keeps the
// list shown before.
func (a *App) fetchProviderModels(id string) {
	d := &a.aiDetail
	d.modelsBusy, d.modelsErr = true, nil
	request, ctx := d.request, a.context()
	a.run(func() {
		models, err := a.state.RefreshProviderModels(ctx, id)
		a.uiUpdate(func() {
			d := &a.aiDetail
			if d.request != request {
				return
			}
			d.modelsBusy = false
			if err != nil {
				d.modelsErr = err
				return
			}
			d.models, d.modelsRead = models, true
		})
		a.stateChanged()
	})
}

// aiDetailAgents are the Agents ticked: the ones sent and not answered yet,
// or the ones heya has accounts for.
func (a *App) aiDetailAgents(provider heyaapi.AIProvider) []string {
	if a.aiDetail.agentsWant != nil {
		return a.aiDetail.agentsWant
	}
	var ticked []string
	for _, agent := range aiAgentsServed {
		for _, bound := range provider.Bound {
			if bound.Agent == agent {
				ticked = append(ticked, agent)
				break
			}
		}
	}
	return ticked
}

// aiDetailAgentsBlock is 能在哪些 Agent 里用 (第 6 屏): a row per Agent with
// a switch at its end that sends the change at once. A switch that cannot be
// used is grey and its row says why: the provider has no interface the Agent
// needs, the direct one (only the official Anthropic API for now), the last
// one on, or its account in use (heya refuses taking that one off). Each bound
// Agent says whether its account is in use.
func (a *App) aiDetailAgentsBlock(c *ui.Context, provider heyaapi.AIProvider) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	ticked := a.aiDetailAgents(provider)
	busy := d.agentsWant != nil || d.deleting
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiDetailAgents(), locales.AiDetailAgentsNote())
		kit.NavGroup(c, func() {
			for i, agent := range aiAgentsListed {
				if i > 0 {
					kit.NavRule(c)
				}
				on := slices.Contains(ticked, agent)
				var bound *heyaapi.AIProviderBinding
				for j := range provider.Bound {
					if provider.Bound[j].Agent == agent {
						bound = &provider.Bound[j]
						break
					}
				}
				why := ""
				switch {
				case agent == "native-api":
					why = locales.AiDetailNativeOnly()
				case !slices.Contains(provider.AgentsAvailable, agent):
					why = locales.AiDetailAgentNoAPI(aiAgentName(agent))
				case on && bound != nil && bound.InUse && d.agentsWant == nil:
					why = locales.AiDetailAgentBusy()
				case on && len(ticked) == 1:
					why = locales.AiDetailAgentLast()
				}
				name := p.InkStrong
				if why != "" && !on {
					name = p.Ink3
				}
				ui.Row(c).FillWidth().Gap(12).Padding(12, 16).AlignItems(ui.Center).Children(func() {
					ui.Column(c).Grow(1).Shrink(1).Basis(0).Gap(4).Children(func() {
						ui.Text(c, aiAgentName(agent)).FontSize(kit.FontBody).Bold().TextColor(name)
						if bound == nil && why == "" {
							return
						}
						ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
							if bound != nil {
								if bound.InUse {
									ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Online)
									ui.Text(c, locales.AiDetailInUse()).FontSize(kit.FontBody).TextColor(p.Ink)
								} else {
									ui.Text(c, locales.AiDetailNotInUse()).FontSize(kit.FontBody).TextColor(p.Ink3)
								}
								if why != "" {
									ui.Text(c, "·").FontSize(kit.FontBody).TextColor(p.Ink3)
								}
							}
							if why != "" {
								ui.Text(c, why).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.4).Pretty().Shrink(1)
							}
						})
					})
					ui.Switch(c, &on).Label(locales.AiDetailAgentToggle(aiAgentName(agent))).Disabled(busy || why != "").OnChange(func() {
						if !busy && why == "" {
							a.setProviderAgents(provider.ID, ticked, agent, on)
						}
					})
				})
			}
		})
		if d.agentsErr != nil && d.agentsWant == nil {
			_, message, _ := appstate.ProviderFailure(d.agentsErr)
			kit.ErrorRow(c, message)
		}
	})
}

// aiDetailEndpoints is 地址: the addresses Heya gives the provider, read
// only, each selectable.
func aiDetailEndpoints(c *ui.Context, endpoints heyaapi.AIProviderEndpoints) {
	p := kit.Colors(c.Theme().Dark)
	rows := []struct{ name, url string }{
		{"Chat Completions", endpoints.Chat},        // l10n:content API name
		{"Responses", endpoints.Responses},          // l10n:content API name
		{"Anthropic Messages", endpoints.Anthropic}, // l10n:content API name
	}
	rows = slices.DeleteFunc(rows, func(row struct{ name, url string }) bool { return row.url == "" })
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiDetailEndpoints(), locales.AiDetailEndpointsNote())
		if len(rows) == 0 {
			ui.Text(c, locales.AiDetailNoEndpoints()).FontSize(kit.FontBody).TextColor(p.Ink2)
			return
		}
		kit.NavGroup(c, func() {
			for i, row := range rows {
				if i > 0 {
					kit.NavRule(c)
				}
				ui.Row(c).FillWidth().Gap(12).Padding(8, 16).AlignItems(ui.Center).Children(func() {
					ui.Text(c, row.name).FontSize(kit.FontBody).TextColor(p.Ink2).Width(160).Shrink(0)
					ui.Text(c, row.url).FontSize(kit.FontBody).Font("monospace").TextColor(p.Ink).Shrink(1).Selectable()
				})
			}
		})
	})
}

// setProviderAgents sends the ticks with agent turned on or off; until heya
// answers they show as sent, then as heya has them (unchanged when refused).
func (a *App) setProviderAgents(id string, ticked []string, agent string, on bool) {
	var want []string
	for _, each := range aiAgentsServed {
		if each == agent && on || each != agent && slices.Contains(ticked, each) {
			want = append(want, each)
		}
	}
	if len(want) == 0 {
		return
	}
	d := &a.aiDetail
	d.agentsWant, d.agentsErr = want, nil
	request, ctx := d.request, a.context()
	a.run(func() {
		err := a.state.SetProviderAgents(ctx, id, want)
		a.uiUpdate(func() {
			if d := &a.aiDetail; d.request == request {
				d.agentsWant, d.agentsErr = nil, err
			}
		})
		a.stateChanged()
	})
}

// deleteProvider asks first, then removes the provider from Heya and Heya
// and goes back to the list; refused (in use), the page stays and says why.
func (a *App) deleteProvider(provider heyaapi.AIProvider) {
	d := &a.aiDetail
	d.confirmingDelete, d.deleteErr = true, nil
	request, ctx, id, name := d.request, a.context(), provider.ID, provider.Name
	a.run(func() {
		var err error
		yes := a.ask(locales.AiDetailDeleteTitle(), locales.AiDetailDeleteQuestion(name), locales.AiDetailDeleteDetail(), locales.CommonDelete())
		if yes {
			a.showAIDeleting(request)
			err = a.state.DeleteProvider(ctx, id)
		}
		a.uiUpdate(func() {
			d := &a.aiDetail
			if d.request != request {
				return
			}
			d.confirmingDelete, d.deleting = false, false
			switch {
			case !yes:
			case err != nil:
				d.deleteErr = err
			default:
				a.closeAIDetail()
			}
		})
		a.stateChanged()
	})
}

// showAIDeleting starts the progress indicator after the user confirms.
func (a *App) showAIDeleting(request *int) {
	a.uiUpdate(func() {
		if d := &a.aiDetail; d.request == request {
			d.deleting = true
		}
	})
}
