package skills

import (
	"context"
	"sort"
	"strconv"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

type form struct {
	installed, add, github bool // installed: the 已安装 view, not 精选
	picked                 bool // 在用 or 精选 is settled: chosen by the person, or once by showsInstalled
	link, query            string
	asking, askFailed      bool   // askSkill: its task is being started; the last one could not be
	detail                 string // skillItem.key of the skill whose details are open
	expanded               string // the key of the skill whose long description is shown in full
	otherOpen              bool   // the 这台电脑上还有… list is unfolded (no search)
	otherShut              string // the search under which the person folded that list
}

// showsInstalled is whether the page shows 在用. It opens on 精选, unless 精选 has nothing left to
// install and would open on one grey line while Heya does use skills ( 实机). That is decided
// once, the first time the list is there, so a later refresh never moves the page under the
// person; while the catalog cannot be read it is not decided, so its reason and 重试 stay in sight.
func (f *form) showsInstalled(list *heyaapi.SkillsResponse) bool {
	if f.picked || list == nil || list.Catalog.FetchedAt == nil || list.Catalog.Error != nil {
		return f.installed
	}
	f.picked = true
	if len(list.Installed) == 0 {
		return f.installed
	}
	have := map[string]bool{}
	for _, skill := range list.Installed {
		have[strings.ToLower(skill.Name)] = true
	}
	for _, skill := range list.Available {
		if !have[strings.ToLower(skill.Name)] {
			return f.installed
		}
	}
	f.installed = true
	return true
}

// elsewhereOpen is whether the 这台电脑上还有… list is unfolded: by its row when there is no
// search; while searching it opens by itself (a hit is why the part is drawn), but the row
// still folds it for that search.
func (f *form) elsewhereOpen(query string) bool {
	if query != "" {
		return f.otherShut != query
	}
	return f.otherOpen
}

// skillItem is one card: a skill of the catalog, installed or not, or one of the person's own.
type skillItem struct {
	name, title, description string
	source                   string // the card's small grey word: 精选, 自己加的, 自带, 来自 Claude Code
	uses                     heyaapi.SkillUses
	version                  int
	installed                *heyaapi.InstalledSkill
}

// key tells a skill that is installed from the catalog's entry of the same name.
func (item skillItem) key() string {
	if item.installed != nil {
		return "installed:" + item.name
	}
	return "featured:" + item.name
}

func (item skillItem) matches(query string) bool {
	query = strings.ToLower(strings.TrimSpace(query))
	return query == "" || strings.Contains(strings.ToLower(item.name+"\n"+item.title+"\n"+item.description), query)
}

func installedItem(skill heyaapi.InstalledSkill) skillItem {
	item := skillItem{name: skill.Name, title: skill.Name, description: skill.Description, source: skillCardSource(skill), uses: skill.Uses, version: skill.Origin.Version, installed: &skill}
	if skill.Title != nil && *skill.Title != "" {
		item.title = *skill.Title
	}
	return item
}

// programName is the program whose folder a borrowed skill comes from, in the person's words.
func programName(program string) string {
	switch program {
	case "claude":
		return locales.SkillsProgramClaude()
	case "codex":
		return locales.SkillsProgramCodex()
	case "agents":
		return locales.SkillsProgramAgents()
	}
	return locales.CommonUnverified()
}

// skillCardSource is the small grey word after a card's name: where the skill came from.
func skillCardSource(skill heyaapi.InstalledSkill) string {
	switch skill.Origin.Kind {
	case "store":
		return locales.SkillsSourceFeaturedShort()
	case "builtin":
		return locales.SkillsOriginBuiltin()
	case "borrowed":
		return locales.SkillsOriginBorrowed(programName(skill.Origin.Program))
	}
	return locales.SkillsSourceOwnShort()
}

// elsewhereSource is the same word for a skill another program keeps.
func elsewhereSource(program string) string {
	return locales.SkillsOriginBorrowed(programName(program))
}

func sortByName(items []skillItem) {
	sort.SliceStable(items, func(i, j int) bool { return strings.ToLower(items[i].name) < strings.ToLower(items[j].name) })
}
func sortElsewhere(items []heyaapi.ElsewhereSkill) {
	sort.SliceStable(items, func(i, j int) bool { return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name) })
}
func elsewhereMatches(skill heyaapi.ElsewhereSkill, query string) bool {
	query = strings.ToLower(strings.TrimSpace(query))
	return query == "" || strings.Contains(strings.ToLower(skill.Name+"\n"+skill.Description), query)
}

func (page *Page) View(c *ui.Context, view appstate.SkillsView) {
	p := kit.Colors(c.Theme().Dark)
	f := &page.form
	list := view.List
	busy := view.Busy || view.Loading || view.Plan != nil
	ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
		if list == nil {
			return
		}
		kit.FieldInput(c, &f.query, locales.SkillsFilter()).Width(300).Label(locales.SkillsFilter())
	})
	if f.askFailed {
		kit.ErrorRow(c, locales.SkillsAskFailed())
	}
	retry := func() {
		if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
			ctx := page.host.Context()
			page.host.Run(func() { page.host.State().RefreshSkills(ctx) })
		}
	}
	code := kit.Fallback(view.Error, view.ReadError)
	if code != "" {
		var end func()
		if list == nil && !view.Loading {
			end = retry // nothing read yet: 重试 at the row's end
		}
		kit.ErrorRowWith(c, skillErrorText(code), "", end)
	}
	if list == nil {
		if view.Loading {
			page.host.Skeleton(c, locales.SkillsLoading())
		} else if code == "" {
			retry()
		}
		return
	}
	if f.showsInstalled(list) {
		page.skillsInstalled(c, list, busy)
		return
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, locales.SkillsFeatured()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).Grow(1)
		refresh := locales.SkillsRefresh()
		if list.Catalog.Error != nil {
			refresh = locales.CommonRetry()
		}
		if kit.CompactOutlineButton(c, refresh).Label(locales.SkillsRefreshLabel()).Disabled(busy).Clicked() {
			ctx := page.host.Context()
			page.host.Run(func() { page.host.State().RefreshSkillCatalog(ctx) })
		}
	})
	if list.Catalog.Error != nil {
		cached := locales.SkillsNoCache()
		if list.Catalog.FetchedAt != nil {
			cached = locales.SkillsCachedAt(*list.Catalog.FetchedAt)
		}
		kit.TeamText(c, locales.SkillsCatalogDown()+" · "+skillErrorText(*list.Catalog.Error)+" · "+cached)
	}
	// Only what is not installed: what is installed, from
	// here or the person's own of the same name, is behind 在用 and nowhere else.
	have := map[string]bool{}
	for _, skill := range list.Installed {
		have[strings.ToLower(skill.Name)] = true
	}
	var items []skillItem
	for _, skill := range list.Available {
		if !have[strings.ToLower(skill.Name)] {
			items = append(items, skillItem{name: skill.Name, title: kit.Fallback(skill.Title, skill.Name), description: skill.Description, uses: skill.Uses, version: skill.Version})
		}
	}
	shown := items[:0:0]
	for _, item := range items {
		if item.matches(f.query) {
			shown = append(shown, item)
		}
	}
	switch {
	case len(items) == 0 && len(list.Available)+len(list.Installed) > 0 && list.Catalog.FetchedAt != nil:
		kit.TeamText(c, locales.SkillsAllInstalled())
	case len(items) == 0:
		kit.TeamText(c, locales.SkillsNoFeatured())
	case len(shown) == 0:
		kit.TeamText(c, locales.SkillsNoMatch(strings.TrimSpace(f.query)))
	}
	if len(shown) == 0 {
		return
	}
	ui.Grid(c).Columns(2).Gap(14).FillWidth().Children(func() {
		for _, item := range shown {
			page.skillCard(c, item)
		}
	})
}

// skillsInstalled is the 在用 view: one row of every skill Heya
// uses, by name, then, folded under it, the skills other programs keep and
// Heya does not use yet. The switch there links one in; the link alone goes
// if it is taken back.
func (page *Page) skillsInstalled(c *ui.Context, list *heyaapi.SkillsResponse, busy bool) {
	f := page.form
	query := strings.TrimSpace(f.query)
	if query == "" {
		f.otherShut = "" // a new search opens the list again
	}
	var inuse []skillItem
	for _, skill := range list.Installed {
		if item := installedItem(skill); item.matches(query) {
			inuse = append(inuse, item)
		}
	}
	var others []heyaapi.ElsewhereSkill
	for _, skill := range list.Elsewhere {
		if elsewhereMatches(skill, query) {
			others = append(others, skill)
		}
	}
	sortByName(inuse)
	sortElsewhere(others)
	// A part with nothing to show while searching is not drawn at all (「这展示
	// 很奇怪」: a bare heading over 没有找到, next to the part that did match).
	if query == "" || len(inuse) > 0 {
		label := locales.SkillsInUseCount(strconv.Itoa(len(list.Installed)))
		if query != "" {
			label = locales.SkillsInUseFiltered(strconv.Itoa(len(inuse)), strconv.Itoa(len(list.Installed)))
		}
		kit.SettingsSection(c, label, "", func() {
			if list.Managed && kit.PrimaryButton(c, locales.SkillsAdd()).Disabled(busy).Clicked() {
				page.form.add = !page.form.add
			}
		}, func() {
			if page.form.add {
				page.skillAdd(c, busy)
			}
			if len(inuse) == 0 {
				ui.Column(c).Padding(11, 14).FillWidth().Children(func() { kit.TeamText(c, locales.SkillsNoInUse()) })
				return
			}
			for i, item := range inuse {
				if i > 0 {
					kit.NavRule(c)
				}
				page.skillRow(c, item, list.Managed, busy)
			}
		})
	}
	if len(others) > 0 || (query == "" && len(list.Elsewhere) > 0) {
		page.skillsElsewhere(c, list.Elsewhere, others, query, busy)
	}
	// Nothing in use, and nothing that matches: two things to say; this one is said once.
	if len(inuse) == 0 && len(others) == 0 && query != "" {
		kit.TeamText(c, locales.SkillsNoMatch(query))
	}
}

// skillRow is one skill in use: its face, name and source, a newer version
// and its button, and a ⋯ with its details and the way out.
func (page *Page) skillRow(c *ui.Context, item skillItem, managed, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	skill := item.installed
	ui.Row(c).FillWidth().Padding(10, 14).Gap(10).AlignItems(ui.Center).Children(func() {
		left := ui.ButtonBase(c).Label(locales.SkillsDetailsLabel(item.name)).Grow(1).Shrink(1).Padding(0)
		if left.Hovered() {
			left.Background(p.Card2)
		}
		left.Children(func() {
			ui.Row(c).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
				skillTileSized(c, item, 30)
				skillNameLines(c, item, 2, kit.FontBody, kit.FontCaption)
			})
		})
		if left.Clicked() {
			page.form.detail = item.key()
		}
		if skill != nil && skill.Withdrawn != nil {
			kit.Tag(c, locales.SkillsWithdrawnTag())
		} else if skill != nil && !skill.Enabled {
			kit.Tag(c, locales.SkillsOffTag())
		}
		if skill != nil && skill.Update != nil && managed {
			kit.Tag(c, locales.SkillsNewVersion(strconv.Itoa(skill.Update.Version)))
			if kit.PrimaryButton(c, locales.SkillsUpdate()).Label(locales.SkillsUpdateLabel(item.name)).Disabled(busy).Clicked() {
				page.planSkill(heyaapi.SkillPlanRequest{Update: item.name})
			}
		}
		chip, open := page.host.MenuButton(c, "skill:"+item.key(), locales.SkillsDetailsLabel(item.name))
		kit.ChipMenu(c, chip, open, func() {
			if kit.SettingsMenuAction(c, locales.SkillsDetails(), locales.SkillsDetailsLabel(item.name)) {
				*open = false
				page.form.detail = item.key()
			}
			if skill != nil && managed && !skillBuiltin(*skill) {
				if kit.SettingsMenuDanger(c, page.skillRemoveWord(*skill, item.name), locales.SkillsRemoveLabel(page.skillRemoveWord(*skill, item.name), item.name)) {
					*open = false
					page.askSkillRemove(item, *skill)
				}
			}
		})
	})
}

// skillBuiltin: Heya's own are neither switched off nor removed.
func skillBuiltin(skill heyaapi.InstalledSkill) bool {
	return skill.Group == "builtin" || skill.Origin.Kind == "builtin"
}

// skillRemoveWord is the row menu's last item for that skill.
func (page *Page) skillRemoveWord(skill heyaapi.InstalledSkill, name string) string {
	switch {
	case skill.Origin.Kind == "borrowed":
		return locales.SkillsTakeBack()
	case skill.Group == "store":
		return locales.SkillsUninstall()
	case skill.Linked:
		return locales.SkillsUnlink()
	}
	return locales.CommonDelete()
}

// askSkillRemove asks the same question the details page asks, then removes,
// takes back or unlinks the skill.
func (page *Page) askSkillRemove(item skillItem, skill heyaapi.InstalledSkill) {
	title, ask, yes, detail := locales.SkillsDeleteTitle(), locales.SkillsDeleteAsk(item.name), locales.SkillsConfirmDelete(), locales.SkillsRemoveDetail()
	remove := func(ctx context.Context, name string) { page.host.State().RemoveSkill(ctx, name) }
	danger := true
	switch {
	case skill.Origin.Kind == "borrowed":
		title, ask, yes, detail = locales.SkillsTakeBackTitle(), locales.SkillsTakeBackAsk(item.name), locales.SkillsConfirmTakeBack(), locales.SkillsTakeBackDetail()
		remove = func(ctx context.Context, name string) { page.host.State().GiveSkillToHeya(ctx, name, false) }
		danger = false
	case skill.Group == "store":
		title, ask, yes = locales.SkillsUninstallTitle(), locales.SkillsUninstallAsk(item.name), locales.SkillsConfirmUninstall()
	case skill.Linked:
		title, ask, yes, detail = locales.SkillsUnlinkTitle(), locales.SkillsUnlinkAsk(item.name), locales.SkillsConfirmUnlink(), locales.SkillsUnlinkDetail()
		danger = false
	}
	ctx, name := page.host.Context(), item.name
	page.host.ShowQuestion(kit.Question{Danger: danger, Title: title, Message: ask, Detail: detail, Yes: yes, Answer: func(yes bool) {
		if yes {
			page.host.Run(func() { remove(ctx, name) })
		}
	}})
}

// skillsElsewhere is 这台电脑上还有 n 个技能没给 Heya 用: shut by default, unfolded by the
// row or by a search that has a hit in it. Each row's switch gives one to Heya.
func (page *Page) skillsElsewhere(c *ui.Context, all, shown []heyaapi.ElsewhereSkill, query string, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	count := strconv.Itoa(len(all))
	label := locales.SkillsElsewhere(count)
	if query != "" {
		label = locales.SkillsElsewhereSearch(strconv.Itoa(len(shown)))
	}
	expanded := page.form.elsewhereOpen(query)
	if ui.ButtonBase(c).Label(label).FillWidth().Children(func() {
		ui.Column(c).Gap(2).Padding(12, 14).FillWidth().Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).Grow(1)
				ui.Text(c, kit.FoldChevron(expanded)).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
			ui.Text(c, locales.SkillsElsewhereHint()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		})
	}).Clicked() {
		if query != "" {
			if expanded {
				page.form.otherShut = query
			} else {
				page.form.otherShut = ""
			}
		} else {
			page.form.otherOpen = !page.form.otherOpen
		}
	}
	if !expanded {
		return
	}
	ui.Column(c).FillWidth().Children(func() {
		for _, skill := range shown {
			skill := skill
			ui.Row(c).Gap(12).AlignItems(ui.Center).FillWidth().Padding(9, 14).Children(func() {
				skillTileSized(c, skillItem{name: skill.Name, title: skill.Name}, 32)
				ui.Column(c).Gap(2).Grow(1).Shrink(1).Basis(0).Children(func() {
					ui.Row(c).Gap(6).AlignItems(ui.Baseline).Children(func() {
						ui.Text(c, skill.Name).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).SingleLine()
						ui.Text(c, elsewhereSource(skill.Program)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					})
					ui.Text(c, kit.Fallback(skill.Description, locales.SkillsNoDescription())).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				})
				ui.Text(c, locales.SkillsGiveToHeya()).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				give := false
				ui.Switch(c, &give).Label(locales.SkillsGiveToHeyaLabel(skill.Name)).Disabled(busy).OnChange(func() {
					if !give {
						return
					}
					ctx, name := page.host.Context(), skill.Name
					page.host.Run(func() { page.host.State().GiveSkillToHeya(ctx, name, true) })
				})
			})
		}
	})
}

var skillTileColors = []string{"#C8553D", "#3D7AC8", "#2F9E78", "#8A5CC8", "#C08A2B", "#2C8FA8"}

// skillTile is the skill's face: its first letter on a colour that is always the same for that name.
func skillTile(c *ui.Context, item skillItem) { skillTileSized(c, item, 40) }

// skillNameLines is a skill's name and source on one line, what it does under
// it, as a row (gap 2, body and caption) or a card (gap 3, a size up) shows it.
func skillNameLines(c *ui.Context, item skillItem, gap, nameSize, noteSize float32) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(gap).Grow(1).Shrink(1).Basis(0).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Baseline).FillWidth().Children(func() {
			ui.Text(c, item.title).FontSize(nameSize).Bold().TextColor(p.InkStrong).SingleLine().Unselectable().Shrink(1)
			if item.source != "" {
				ui.Text(c, item.source).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine().Unselectable()
			}
		})
		ui.Text(c, kit.Fallback(item.description, locales.SkillsNoDescription())).FontSize(noteSize).TextColor(p.Ink2).SingleLine().Unselectable()
	})
}

// skillTileSized is skillTile at another size: the details show it larger.
func skillTileSized(c *ui.Context, item skillItem, size float32) {
	sum := 0
	for _, r := range item.name {
		sum += int(r)
	}
	letter := strings.ToUpper(string([]rune(kit.Fallback(item.title, item.name))[:1]))
	ui.Box(c).Size(size, size).Radius(size / 4).Background(ui.Hex(skillTileColors[sum%len(skillTileColors)])).Children(func() {
		ui.Text(c, letter).FontSize(size * 0.45).Bold().TextColor(ui.Hex("#FFFFFF")).Margin(ui.Auto)
	})
}

// skillCard: the face, the name and one line of what it does, and a word of its state. The
// whole card is one button that opens the skill's details over the page, where everything
// done with a skill is done (: opened
// in place, a card pulled its neighbour in the row to its own height).
func (page *Page) skillCard(c *ui.Context, item skillItem) {
	p := kit.Colors(c.Theme().Dark)
	skill := item.installed
	card := ui.ButtonBase(c).Label(locales.SkillsDetailsLabel(item.name)).FillWidth().Padding(14, 16).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line)
	card.Children(func() {
		ui.Row(c).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
			skillTile(c, item)
			skillNameLines(c, item, 3, kit.FontEmphasis, kit.FontBody)
			switch {
			case skill == nil:
			case skill.Withdrawn != nil:
				kit.Tag(c, locales.SkillsWithdrawnTag())
			case skill.Update != nil:
				kit.Tag(c, locales.SkillsUpdateTag())
			case !skill.Enabled:
				kit.Tag(c, locales.SkillsOffTag())
			}
		})
	})
	if card.Clicked() {
		page.form.detail = item.key()
	}
}

func (page *Page) skillAdd(c *ui.Context, busy bool) {
	p := kit.Colors(c.Theme().Dark)
	f := &page.form
	ui.Column(c).Padding(12, 14).Gap(8).FillWidth().Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).Children(func() {
		ui.Row(c).Gap(8).FillWidth().Children(func() {
			if kit.CompactOutlineButton(c, locales.SkillsAddByAI()).Disabled(busy).Clicked() {
				f.add = false
				page.host.StartStarter(locales.SkillsAddStarter())
			}
			if kit.CompactOutlineButton(c, locales.SkillsAddFolder()).Disabled(busy).Clicked() {
				page.host.ChooseFolder(func(path string) { page.planSkill(heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Path: path}}) })
			}
			if kit.CompactOutlineButton(c, locales.SkillsAddGithub()).Disabled(busy).Clicked() {
				f.github = true
			}
		})
		if f.github {
			kit.FieldInput(c, &f.link, locales.SkillsGithubHint()).FillWidth().Label(locales.SkillsGithubLabel()).Disabled(busy)
			ui.Row(c).Gap(8).Children(func() {
				if kit.PrimaryButton(c, locales.SkillsPreviewImport()).Disabled(busy || strings.TrimSpace(f.link) == "").Clicked() {
					page.planSkill(heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Github: strings.TrimSpace(f.link)}})
				}
				if kit.OutlineButton(c, locales.SkillsCancelImport()).Disabled(busy).Clicked() {
					f.github, f.link = false, ""
				}
			})
		}
	})
}

func (page *Page) planSkill(request heyaapi.SkillPlanRequest) {
	ctx := page.host.Context()
	page.host.Run(func() { page.host.State().PlanSkill(ctx, request) })
}

func skillProblem(code string) string {
	switch code {
	case "too-many":
		return locales.SkillsProblemTooMany()
	case "invalid":
		return locales.SkillsProblemInvalid()
	}
	return locales.CommonUnverified()
}

func skillOriginText(origin heyaapi.SkillOrigin, full bool) string {
	switch origin.Kind {
	case "own":
		return locales.SkillsOriginOwn()
	case "folder":
		return locales.SkillsOriginFolder()
	case "store":
		return locales.SkillsOriginFeatured(strconv.Itoa(origin.Version))
	case "github":
		if source := origin.Source; source != nil {
			commit := source.Commit
			if !full && len(commit) > 7 {
				commit = commit[:7]
			}
			return locales.SkillsOriginGithub(source.Owner+"/"+source.Repo, commit)
		}
	case "builtin":
		return locales.SkillsOriginBuiltin()
	case "borrowed":
		return programName(origin.Program)
	}
	return locales.CommonUnverified()
}

// skillErrorText says a fixed error code (never a server's message) in the person's words.
func skillErrorText(code string) string {
	switch code {
	case "signature":
		return locales.SkillsErrSignature()
	case "integrity":
		return locales.SkillsErrIntegrity()
	case "rollback":
		return locales.SkillsErrRollback()
	case "network":
		return locales.SkillsErrNetwork()
	case "too-large":
		return locales.SkillsErrTooLarge()
	case "unsafe-path":
		return locales.SkillsErrUnsafePath()
	case "conflict":
		return locales.SkillsErrConflict()
	case "plan-gone":
		return locales.SkillsErrPlanGone()
	case "blocked":
		return locales.SkillsErrBlocked()
	case "busy":
		return locales.SkillsErrBusy()
	case "local-only":
		return locales.SkillsErrLocalOnly()
	case "unmanaged":
		return locales.SkillsErrUnmanaged()
	case "invalid":
		return locales.SkillsErrInvalid()
	case "unknown-skill":
		return locales.SkillsErrUnknownSkill()
	case "needs-confirm":
		return locales.SkillsErrNeedsConfirm()
	case "incompatible":
		return locales.SkillsErrIncompatible()
	case "builtin":
		return locales.SkillsErrBuiltin()
	}
	return locales.SkillsErrFailed()
}
