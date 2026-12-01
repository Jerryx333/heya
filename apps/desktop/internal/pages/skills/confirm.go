package skills

import (
	"strconv"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func skillUseWord(value string) string {
	switch value {
	case "yes":
		return locales.SkillsYes()
	case "no":
		return locales.SkillsNo()
	}
	return locales.CommonUnverified()
}

// skillUses lists what a skill uses: its program files are a fact; network and secrets are
// the publisher's signed word for a featured skill, hints for any other.
func skillUses(c *ui.Context, uses heyaapi.SkillUses, featured bool) {
	kit.TeamText(c, locales.SkillsUsesTitle())
	scripts := locales.SkillsUsesTextOnly()
	if len(uses.Scripts) > 0 {
		scripts = locales.SkillsUsesPrograms() + "\n" + strings.Join(uses.Scripts, "\n")
	}
	kit.TeamText(c, scripts)
	kit.TeamText(c, locales.SkillsUsesNetwork(skillUseWord(uses.Network)))
	kit.TeamText(c, locales.SkillsUsesSecrets(skillUseWord(uses.Secrets)))
	notes, title := uses.Hints, locales.SkillsUsesHints()
	if featured {
		notes, title = uses.Notes, locales.SkillsUsesNotes()
	}
	if len(notes) > 0 {
		kit.TeamText(c, title+"\n"+strings.Join(notes, "\n"))
	}
}

// Consent is attached to the immutable plan ID, with a scrollable inventory:
// a large bundle must never push the cancel/confirm buttons out of the window.
func (page *Page) skillConfirmModal(c *ui.Context) {
	view := page.host.State().Snapshot().Skills
	plan := view.Plan
	if plan == nil {
		return
	}
	if view.List == nil || !view.List.Managed {
		page.host.State().CancelSkillPlan()
		return
	}
	open, cancel, apply := true, false, false
	kit.ThemedDialog(c, &open, func(panel ui.Element) {
		panel.Label(locales.SkillsConfirmTitle())
		ui.Column(c).Width(500).Gap(12).Children(func() {
			ui.Text(c, locales.SkillsConfirmAsk(plan.Name)).FontSize(kit.FontSection).Bold().TextColor(kit.Colors(c.Theme().Dark).InkStrong)
			ui.Scroll(c).MaxHeight(360).FillWidth().Children(func() {
				ui.Column(c).Gap(8).FillWidth().Children(func() {
					kit.TeamText(c, kit.Fallback(plan.Description, locales.SkillsNoDescription()))
					skillUses(c, plan.Uses, plan.Origin.Kind == "store")
					kit.TeamText(c, locales.SkillsSource(skillOriginText(plan.Origin, true)))
					if plan.Origin.Kind != "store" {
						kit.TeamText(c, locales.SkillsConfirmUnsigned())
					}
					switch old := plan.Replaces; {
					case old == nil:
						kit.TeamText(c, locales.SkillsReplacesNone())
					case old.Group == "store" && old.Version != nil:
						kit.TeamText(c, locales.SkillsReplacesFeatured(plan.Name, strconv.Itoa(*old.Version)))
					default:
						kit.TeamText(c, locales.SkillsReplacesOwn(plan.Name))
					}
					if plan.Replaces != nil && plan.Replaces.Changed {
						kit.TeamText(c, locales.SkillsReplacesChanged())
					}
					kit.TeamText(c, locales.SkillsInstallNotice())
				})
			})
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				cancel = kit.OutlineButton(c, locales.CommonCancel()).AutoFocus().Clicked()
				apply = kit.PrimaryButton(c, locales.SkillsConfirmInstall()).Disabled(view.Busy).Clicked()
			})
		})
	})
	if cancel || !open {
		page.host.State().CancelSkillPlan()
	} else if apply {
		ctx, id := page.host.Context(), plan.ID
		page.host.Run(func() { page.host.State().ApplySkill(ctx, id) })
	}
}
