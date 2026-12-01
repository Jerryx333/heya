package skills

import (
	"context"
	"strconv"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// skillItemOf finds the skill a card opened: installed, or the catalog's entry.
func skillItemOf(list *heyaapi.SkillsResponse, key string) (skillItem, bool) {
	if list == nil {
		return skillItem{}, false
	}
	for _, skill := range list.Installed {
		if item := installedItem(skill); item.key() == key {
			return item, true
		}
	}
	for _, skill := range list.Available {
		item := skillItem{name: skill.Name, title: kit.Fallback(skill.Title, skill.Name), description: skill.Description, uses: skill.Uses, version: skill.Version}
		if item.key() == key {
			return item, true
		}
	}
	return skillItem{}, false
}

// skillStat is one cell of the row of facts under the description: a value over what it is.
func skillStat(c *ui.Context, value, label string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(4).Grow(1).Shrink(1).Basis(0).AlignItems(ui.Center).Children(func() {
		ui.Text(c, value).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).SingleLine()
		ui.Text(c, label).FontSize(kit.FontCaption).TextColor(p.Ink3)
	})
}

// skillSourceShort is where a skill came from in a word or two, for the row of facts; the
// whole of it (the repository and commit) is under 更多.
func skillSourceShort(origin heyaapi.SkillOrigin) string {
	switch origin.Kind {
	case "own":
		return locales.SkillsSourceOwnShort()
	case "folder":
		return locales.SkillsSourceFolderShort()
	case "store":
		return locales.SkillsSourceFeaturedShort()
	case "github":
		return "GitHub"
	case "builtin":
		return locales.SkillsOriginBuiltin()
	case "borrowed":
		return elsewhereSource(origin.Program)
	}
	return locales.CommonUnverified()
}

// skillDescriptionFold is how long a description is shown whole; a longer one is cut to three
// lines with 展开 under it.
const skillDescriptionFold = 110

// skillDetailModal is a skill's details over the page, and everything done with it: install,
// the switch, update, 问 AI, remove. An action that asks something more (the
// install preview, the question before removing) or leaves the page shuts it first.
//
// Laid out after WorkBuddy's: what is done with the
// skill sits under its name, × shuts it, the description is whole (a long one folds), the facts
// are one row of cells, and what few look for (name, where it is, remove) is under 更多.
func (page *Page) skillDetailModal(c *ui.Context) {
	f := &page.form
	if f.detail == "" {
		return
	}
	view := page.host.State().Snapshot().Skills
	item, ok := skillItemOf(view.List, f.detail)
	if !ok { // installed or removed meanwhile
		f.detail = ""
		return
	}
	p := kit.Colors(c.Theme().Dark)
	skill := item.installed
	managed := view.List.Managed
	busy := view.Busy || view.Loading || view.Plan != nil
	// Heya's own are neither switched off nor removed; a borrowed one is not Heya's to delete,
	// only to stop using.
	builtin := skill != nil && (skill.Group == "builtin" || skill.Origin.Kind == "builtin")
	borrowed := skill != nil && skill.Origin.Kind == "borrowed"
	open, done := true, false
	kit.ThemedDialog(c, &open, func(panel ui.Element) {
		panel.Label(locales.SkillsDetailTitle(item.name)).Padding(26)
		ui.Column(c).Width(620).Gap(18).Children(func() {
			ui.Row(c).Gap(16).AlignItems(ui.Start).Children(func() {
				skillTileSized(c, item, 68)
				ui.Column(c).Gap(12).Grow(1).Shrink(1).Basis(0).Children(func() {
					ui.Text(c, item.title).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong)
					ui.Row(c).Gap(8).AlignItems(ui.Center).Wrap().Children(func() {
						if skill == nil && managed && kit.PrimaryButton(c, locales.SkillsInstall()).Label(locales.SkillsInstallLabel(item.name)).Disabled(busy).Clicked() {
							done = true
							page.planSkill(heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Store: item.name}})
						}
						if skill != nil && skill.Update != nil && managed && kit.PrimaryButton(c, locales.SkillsUpdate()).Label(locales.SkillsUpdateLabel(item.name)).Disabled(busy).Clicked() {
							done = true
							page.planSkill(heyaapi.SkillPlanRequest{Update: item.name})
						}
						// Into a conversation about it.
						// Heya's own live in the engine: a task must not edit them.
						if skill != nil && managed && !builtin && plainPath(skill.Dir) && kit.OutlineButton(c, locales.SkillsAskAI()).Label(locales.SkillsAskAILabel(item.name)).Disabled(f.asking).Clicked() {
							done = true
							page.askSkill(*skill)
						}
						if skill != nil && managed && !builtin {
							on := skill.Enabled
							blocked := skill.Withdrawn != nil && skill.Withdrawn.Blocked
							ui.Spacer(c)
							ui.Text(c, locales.SkillsEnabled()).FontSize(kit.FontBody).TextColor(p.Ink2)
							ui.Switch(c, &on).Label(locales.SkillsSwitchLabel(item.name)).Disabled(busy || blocked).OnChange(func() {
								ctx, name := page.host.Context(), item.name
								page.host.Run(func() { page.host.State().SetSkillEnabled(ctx, name, on) })
							})
						}
					})
				})
				if kit.QuietButton(c, "✕").Label(locales.SkillsDetailClose()).Tooltip(locales.SkillsDetailClose()).Clicked() {
					done = true
				}
			})
			ui.Scroll(c).MaxHeight(430).FillWidth().Children(func() {
				ui.Column(c).Gap(16).FillWidth().Children(func() {
					ui.Column(c).Gap(6).FillWidth().Children(func() {
						description := kit.Fallback(item.description, locales.SkillsNoDescription())
						text := ui.Text(c, description).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.55).Pretty().FillWidth()
						if len([]rune(description)) > skillDescriptionFold {
							word := locales.SkillsShowLess()
							if f.expanded != f.detail {
								text.MaxLines(3).Ellipsis("…")
								word = locales.SkillsShowMore()
							}
							ui.Row(c).Children(func() {
								if kit.AccentTextButton(c, word).Clicked() {
									if f.expanded == f.detail {
										f.expanded = ""
									} else {
										f.expanded = f.detail
									}
								}
							})
						}
						if skill != nil && skill.Withdrawn != nil {
							kit.TeamText(c, locales.SkillsWithdrawn(skill.Withdrawn.Reason))
						}
						if skill != nil && skill.Problem != nil {
							kit.TeamText(c, locales.SkillsUnreadable(skillProblem(*skill.Problem)))
						}
						if builtin {
							kit.TeamText(c, locales.SkillsBuiltinNote())
						} else if borrowed {
							kit.TeamText(c, locales.SkillsBorrowedNote())
						}
						ui.Row(c).Gap(8).Wrap().Children(func() {
							if skill != nil && skill.Changed {
								kit.Tag(c, locales.SkillsChangedTag())
							}
							if skill != nil && skill.Update != nil {
								kit.Tag(c, locales.SkillsUpdateTag())
							}
						})
					})
					// The facts in one row. What a link's folder holds was not looked through (it is
					// another tool's, or a repository), and an older heya's whitelist was never looked at.
					uses, known := item.uses, skill == nil || (managed && !skill.Linked)
					ui.Box(c).Height(1).FillWidth().Background(p.Line)
					ui.Row(c).Gap(8).FillWidth().Children(func() {
						switch {
						case skill == nil:
							skillStat(c, "v"+strconv.Itoa(item.version), locales.SkillsStatVersion())
						case !managed:
							skillStat(c, locales.SkillsSourceConfigShort(), locales.SkillsStatSource())
						case skill.Origin.Kind == "store":
							skillStat(c, "v"+strconv.Itoa(skill.Origin.Version), locales.SkillsStatVersion())
						default:
							skillStat(c, skillSourceShort(skill.Origin), locales.SkillsStatSource())
						}
						if skill != nil && managed && skill.Linked {
							skillStat(c, locales.SkillsContentLink(), locales.SkillsStatContent())
							skillStat(c, locales.CommonUnverified(), locales.SkillsStatNetwork())
							skillStat(c, locales.CommonUnverified(), locales.SkillsStatSecrets())
						}
						if known {
							content := locales.SkillsContentText()
							if len(uses.Scripts) > 0 {
								content = locales.SkillsContentPrograms(strconv.Itoa(len(uses.Scripts)))
							}
							skillStat(c, content, locales.SkillsStatContent())
							skillStat(c, skillUseWord(uses.Network), locales.SkillsStatNetwork())
							skillStat(c, skillUseWord(uses.Secrets), locales.SkillsStatSecrets())
						}
					})
					ui.Box(c).Height(1).FillWidth().Background(p.Line)
					featured := skill == nil || skill.Origin.Kind == "store"
					notes, title := uses.Hints, locales.SkillsUsesHints()
					if featured {
						notes, title = uses.Notes, locales.SkillsUsesNotes()
					}
					if known && len(uses.Scripts) > 0 {
						kit.TeamText(c, locales.SkillsUsesPrograms()+"\n"+strings.Join(uses.Scripts, "\n"))
					}
					if known && len(notes) > 0 {
						kit.TeamText(c, title+"\n"+strings.Join(notes, "\n"))
					}
					ui.Text(c, locales.SkillsMore()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
					ui.Row(c).Gap(12).AlignItems(ui.Center).FillWidth().Padding(12, 14).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
						ui.Column(c).Gap(4).Grow(1).Shrink(1).Basis(0).Children(func() {
							kit.TeamText(c, locales.SkillsNameLine(item.name))
							switch {
							case skill == nil:
								kit.TeamText(c, locales.SkillsSource(locales.SkillsOriginFeatured(strconv.Itoa(item.version))))
							case !managed:
								kit.TeamText(c, locales.SkillsSourceConfig())
							default:
								kit.TeamText(c, locales.SkillsSource(skillOriginText(skill.Origin, false)))
								if skill.Dir != "" {
									kit.TeamText(c, locales.SkillsLocation(skill.Dir))
								}
							}
						})
						if skill != nil && managed && !builtin {
							action, title, ask, yes, detail := locales.CommonDelete(), locales.SkillsDeleteTitle(), locales.SkillsDeleteAsk(item.name), locales.SkillsConfirmDelete(), locales.SkillsRemoveDetail()
							remove := func(ctx context.Context, name string) { page.host.State().RemoveSkill(ctx, name) }
							// Taking back or unlinking leaves the skill folder; only deleting and uninstalling cannot be undone.
							danger := true
							switch {
							case borrowed:
								action, title, ask, yes, detail = locales.SkillsTakeBack(), locales.SkillsTakeBackTitle(), locales.SkillsTakeBackAsk(item.name), locales.SkillsConfirmTakeBack(), locales.SkillsTakeBackDetail()
								remove = func(ctx context.Context, name string) { page.host.State().GiveSkillToHeya(ctx, name, false) }
								danger = false
							case skill.Group == "store":
								action, title, ask, yes = locales.SkillsUninstall(), locales.SkillsUninstallTitle(), locales.SkillsUninstallAsk(item.name), locales.SkillsConfirmUninstall()
							case skill.Linked:
								action, title, ask, yes, detail = locales.SkillsUnlink(), locales.SkillsUnlinkTitle(), locales.SkillsUnlinkAsk(item.name), locales.SkillsConfirmUnlink(), locales.SkillsUnlinkDetail()
								danger = false
							}
							if kit.OutlineButton(c, action).TextColor(kit.Colors(c.Theme().Dark).Danger).Label(locales.SkillsRemoveLabel(action, item.name)).Disabled(busy).Clicked() {
								done = true
								ctx, name := page.host.Context(), item.name
								page.host.ShowQuestion(kit.Question{Danger: danger, Title: title, Message: ask, Detail: detail, Yes: yes, Answer: func(yes bool) {
									if yes {
										page.host.Run(func() { remove(ctx, name) })
									}
								}})
							}
						}
					})
				})
			})
		})
	})
	if done || !open {
		f.detail, f.expanded = "", ""
	}
}
