package main

import (
	"regexp"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// A menu that picks a model in three steps, maker → model → tier (// 「改成选择厂家，然后选择模型，然后选择强度」): New task's Agent chip, a
// task's model chip and the Agents settings' lanes all pick through it. One
// model sits on one row however many accounts offer it (except settings, which
// supply group to keep each tool/account visible); the account it runs on
// is the one in use, else the first preferred, else the first, and when there
// are more they are listed under the tiers. A tier the account in use does not
// take moves to another, said by its row (codex-sol 评审).

// pickChoice is one model on one account, as the menu offers it.
type pickChoice struct {
	group                 string // settings keep each tool/account visible on its own model row
	identity              string
	native                bool
	account, accountLabel string // the account's key (a seat, or agent/account) and its name
	maker, makerLabel     string
	model, name           string
	latest                bool     // an alias that follows its family's newest (opus, #593)
	tiers                 []string // none: the model takes no tier
	defaultTier           string   // the tier it goes on when the one in use is not among them
	off                   bool     // switched off: shown grey, not picked
	offNote               string   // why it is off, when not paused
	mark                  string   // a word beside a row that is not off: 按量 for an account billed by use
	via                   string   // the line under a row: which provider and how it bills
	sources               string   // every Agent · 供应商 it runs on, for the search only (the line under it stops at two)
	reads                 string   // how much the model reads at once, said under the row (contextWindow)
	// section, when set, is the group a row is listed under in place of its
	// maker (a task's menu: Agent · provider); the maker still names
	// the model for 最近用过 and 收藏.
	section, sectionLabel string
}

// sectionOf is the group a choice is listed under: its section, else its maker.
func (choice pickChoice) sectionOf() (string, string) {
	if choice.section != "" {
		return choice.section, choice.sectionLabel
	}
	if choice.maker == "" {
		// 其他 has a key of its own: "" is 全部, so 其他 chosen lit both ( 细节普查).
		return pickerOtherMaker, choice.makerLabel
	}
	return choice.maker, choice.makerLabel
}

// pickerOtherMaker is the group of models whose maker is not told (其他).
const pickerOtherMaker = "\x00other"

// below is the line under a row: where its accounts run it and how they
// bill (each said once), else the mark its accounts share.
func (r pickModelRow) below() string {
	var vias []string
	for _, choice := range r.choices {
		if !choice.off && choice.via != "" && !slices.Contains(vias, choice.via) {
			vias = append(vias, choice.via)
		}
	}
	below := strings.Join(vias, locales.CommonListSeparator())
	if mark := r.mark(); mark != "" && !strings.Contains(below, mark) {
		below = strings.TrimPrefix(below+" · "+mark, " · ")
	}
	for _, choice := range r.choices {
		if choice.reads != "" {
			return strings.TrimSuffix(choice.reads+" · "+below, " · ")
		}
	}
	return below
}

// mark is the word every account of the row shares (按量 when each bills by use), else none.
func (r pickModelRow) mark() string {
	if len(r.choices) == 0 {
		return ""
	}
	for _, choice := range r.choices {
		if choice.mark != r.choices[0].mark {
			return ""
		}
	}
	return r.choices[0].mark
}

// pickAt is a pick: the account, model and tier.
type pickAt struct{ account, model, tier string }

// pickerBrowse is what the menu shows: the maker whose models it lists, and the
// model row (by its name) whose tiers, until a pick is made; it opens on the one in use.
type pickerBrowse struct {
	open         bool
	maker, model string // maker "": 全部; model: the row's pickerID
	query        string // the search's words
}

type pickMenu struct {
	choices []pickChoice
	at      pickAt   // the pick in use; none for nothing yet
	prefer  []string // accounts landed on before the first, after the one in use
	// stage: a model's row only shows its tiers, the pick waits for one (the
	// settings save each pick, so a model and then a tier would be two saves).
	stage bool
	// listH, when set, is the model list's most height in place of pickerListH: a menu with less room
	// under its button keeps the list shorter rather than scroll twice or run past the window.
	listH float32
	tier  func(string) string // how a tier is said
	// tierNote, when set, says a third-column tier row on the account that would
	// run it: its note and whether to grey it out (new task's exact model menu
	// greys by cells and marks metered tiers 按量). Left nil, the seat menu and
	// the settings' lanes keep their tier rows exactly as before.
	tierNote func(account, tier string) (note string, off bool)
	// tierRank, when set, ranks third-column tiers for this menu only (the new
	// task menu puts the null tier "默认" last). nil keeps tierOrder for the
	// seat menu and the settings' lanes, where "" still comes first.
	tierRank func(string) int
	pick     func(at pickAt, done bool)
	// prefs keeps 最近用过 and 收藏; nil shows neither and no stars.
	prefs *modelPrefs
	// manage, when set, is 管理模型… at the foot (Settings → AI).
	manage func()
}

// pickModelRow is one model as people say it: the accounts that offer it,
// each with its own ID for it (DeepSeek V4.1 Flash is deepseek-flash through
// Claude Code, another through pi or WorkBuddy).
type pickModelRow struct {
	key, name string // key: the name, case aside
	latest    bool
	choices   []pickChoice
}

// has says whether the row offers that model on that account.
func (r pickModelRow) has(at pickAt) bool {
	return slices.ContainsFunc(r.choices, func(c pickChoice) bool { return c.account == at.account && c.model == at.model })
}

type pickMakerRow struct {
	maker, label string
	models       []pickModelRow
}

// pickRows groups the choices by maker and by the model's name, in the order they come.
func pickRows(choices []pickChoice) []pickMakerRow {
	var makers []pickMakerRow
	for _, choice := range choices {
		section, label := choice.sectionOf()
		i := slices.IndexFunc(makers, func(m pickMakerRow) bool { return m.maker == section })
		if i < 0 {
			makers = append(makers, pickMakerRow{maker: section, label: label})
			i = len(makers) - 1
		}
		m := &makers[i]
		// Two of one account's models said alike stay apart, so a row has
		// one model per account (codex-sol 评审).
		key := strings.ToLower(choice.name)
		if choice.group != "" {
			key += "\x00" + choice.group
		}
		j := slices.IndexFunc(m.models, func(r pickModelRow) bool {
			return r.key == key && !slices.ContainsFunc(r.choices, func(c pickChoice) bool { return c.account == choice.account })
		})
		if j < 0 && slices.ContainsFunc(m.models, func(r pickModelRow) bool { return r.key == key }) {
			key += "\x00" + choice.model
		}
		if j < 0 {
			m.models = append(m.models, pickModelRow{key: key, name: choice.name, latest: choice.latest})
			j = len(m.models) - 1
		}
		m.models[j].choices = append(m.models[j].choices, choice)
	}
	return makers
}

func (m pickMakerRow) off() bool {
	return !slices.ContainsFunc(m.models, func(r pickModelRow) bool { return !r.off() })
}

func (r pickModelRow) off() bool {
	return !slices.ContainsFunc(r.choices, func(c pickChoice) bool { return !c.off })
}

// offNote says why a row that is off is: its accounts' own word, else paused.
func (r pickModelRow) offNote() string {
	for _, choice := range r.choices {
		if choice.offNote != "" {
			return choice.offNote
		}
	}
	return locales.TaskModelPaused()
}

// offNote says why a maker that is off is: a short word (paused, switched off) only when every model says
// it, the first model's; else the first longer reason.
func (m pickMakerRow) offNote() string {
	for _, row := range m.models {
		if note := row.offNote(); !shortOff(note) {
			return note
		}
	}
	if len(m.models) > 0 {
		return m.models[0].offNote()
	}
	return locales.TaskModelPaused()
}

// shortOff: a reason said beside the row (paused, switched off), not under it as a computer's is.
func shortOff(note string) bool {
	return note == locales.TaskModelPaused() || note == locales.TaskModelSeatOff()
}

// tiers are the tiers any account takes the model at, light to heavy. rank,
// when given, orders them for just this menu; nil uses tierOrder.
func (r pickModelRow) tiers(rank ...func(string) int) []string {
	var tiers []string
	for _, choice := range r.choices {
		for _, tier := range choice.tiers {
			if !choice.off && !slices.Contains(tiers, tier) {
				tiers = append(tiers, tier)
			}
		}
	}
	by := func(tier string) int {
		if i := slices.Index(tierOrder, tier); i >= 0 {
			return i
		}
		return len(tierOrder)
	}
	if len(rank) > 0 && rank[0] != nil {
		by = rank[0]
	}
	slices.SortStableFunc(tiers, func(x, y string) int { return by(x) - by(y) })
	return tiers
}

// A direct session offers only its own effort values; CLI tiers would do nothing.
func (r pickModelRow) menuTiers(current string, rank func(string) int) []string {
	for _, choice := range r.choices {
		if choice.native && choice.account == current && !choice.off {
			return (pickModelRow{choices: []pickChoice{choice}}).tiers(rank)
		}
	}
	return r.tiers(rank)
}

// tierOrder is the order tiers are listed in; "" (the model's own) first.
var tierOrder = []string{"", "low", "medium", "high", "xhigh", "max", "ultra"}

// exactTierRank orders the new task model menu's third column with the null
// tier ("默认") after every named tier, instead of first as tierOrder has it.
// It is passed through pickMenu.tierRank, so other menus keep tierOrder.
// Named tiers follow tierOrder; an unlisted named tier still stays before "".
func exactTierRank(tier string) int {
	if tier == "" {
		return len(tierOrder) + 1
	}
	if i := slices.Index(tierOrder, tier); i >= 0 {
		return i
	}
	return len(tierOrder)
}

// choice is the account the model runs on at a tier: of those on that take
// it (any when byTier is off), the one in use, else the first preferred,
// else the first.
func (r pickModelRow) choice(tier string, byTier bool, accounts []string) pickChoice {
	// Direct sessions have no CLI effort flags. Keep their current connection.
	if len(accounts) > 0 {
		for _, choice := range r.choices {
			if !choice.off && choice.native && choice.account == accounts[0] {
				return choice
			}
		}
	}
	var on, takes []pickChoice
	for _, choice := range r.choices {
		if !choice.off {
			on = append(on, choice)
			if byTier && slices.Contains(choice.tiers, tier) {
				takes = append(takes, choice)
			}
		}
	}
	if len(takes) == 0 {
		takes = on
	}
	for _, account := range accounts {
		for _, choice := range takes {
			if account != "" && choice.account == account {
				return choice
			}
		}
	}
	for _, choice := range takes {
		if !choice.native {
			return choice
		}
	}
	return takes[0]
}

// tierFor is the tier a choice goes on: the one asked for when it takes it,
// else its default, else its lightest; none for a model with no tiers.
func (choice pickChoice) tierFor(tier string) string {
	switch {
	case len(choice.tiers) == 0:
		return ""
	case slices.Contains(choice.tiers, tier):
		return tier
	case slices.Contains(choice.tiers, choice.defaultTier):
		return choice.defaultTier
	}
	return choice.tiers[0]
}

// menuItemMarked is menuItem with a mark (按量) under the name rather than beside it, so a long name stays
// whole in a narrow column (工作单 228 v4: 「DeepSeek V4.1 Flash（Mistral）」 was cut to 「…(M…」). No mark: menuItem.
func menuItemMarked(c *ui.Context, text, note, mark string, chosen bool) bool {
	if mark == "" {
		return menuItem(c, text, note, false, chosen)
	}
	p := kit.Colors(c.Theme().Dark)
	row := kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(3, 9).Radius(5), 4)
	if chosen {
		row.Background(p.AccentSoft)
	} else if row.Hovered() {
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Column(c).Gap(1).Grow(1).Children(func() {
			ui.Row(c).Gap(10).AlignItems(ui.Baseline).Children(func() {
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
				if note != "" {
					ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
				}
			})
			ui.Text(c, mark).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	return row.Clicked()
}

// guessMaker is the maker a model's name tells, as heya's modelMaker
// (src/team/roster.ts), or its tool (Codex runs OpenAI's); none when neither.
func guessMaker(model, adapter string) string {
	id := strings.ToLower(model)
	if i := strings.LastIndex(id, "/"); i >= 0 {
		id = id[i+1:]
	}
	switch {
	case claudeModel.MatchString(id) || strings.HasPrefix(id, "claude-"):
		return "anthropic"
	case id == "@default" && adapter == "claude":
		return "anthropic"
	case openAIModel.MatchString(id) || adapter == "codex":
		return "openai"
	case strings.Contains(id, "deepseek"):
		return "deepseek"
	case strings.HasPrefix(id, "qwen") || strings.HasPrefix(id, "qmodel") || strings.Contains(id, "qianwen"):
		return "qwen"
	case hunyuanModel.MatchString(id):
		return "tencent"
	case strings.HasPrefix(id, "kimi") || strings.HasPrefix(id, "moonshot"):
		return "moonshot"
	case strings.HasPrefix(id, "glm"):
		return "zhipu"
	case strings.HasPrefix(id, "minimax"):
		return "minimax"
	case strings.HasPrefix(id, "gemini"):
		return "google"
	case strings.Contains(id, "doubao"):
		return "bytedance"
	}
	return ""
}

var (
	openAIModel  = regexp.MustCompile(`^(gpt-|o[134](-|$)|codex)`)
	hunyuanModel = regexp.MustCompile(`^hy\d`)
)

// makerLabel is how a maker is said: as heya says it when it has (the lock
// options), else by its name; 「其他」 for one not told.
func (a *App) makerLabel(maker string) string {
	if maker == "" {
		return locales.TaskPickerOther()
	}
	if a.lock.options != nil {
		for _, choice := range a.lock.options.Makers {
			if choice.Maker == maker && choice.Label != "" {
				return choice.Label
			}
		}
	}
	switch maker {
	case "tencent":
		return locales.TaskPickerHunyuan()
	case "bytedance":
		return locales.TaskPickerDoubao()
	}
	names := map[string]string{"anthropic": "Anthropic", "openai": "OpenAI", "deepseek": "DeepSeek", "qwen": "Qwen", // l10n:content 厂商名
		"moonshot": "Kimi", "zhipu": "GLM", "minimax": "MiniMax", "google": "Gemini"} // l10n:content 厂商名
	return kit.Fallback(names[maker], maker)
}

// accountChoices shows one row per credential, preserving a direct session's current tool.
func (r pickModelRow) accountChoices(current string) []pickChoice {
	var out []pickChoice
	for _, choice := range r.choices {
		if choice.off {
			continue
		}
		key := choice.identity
		if key == "" {
			key = choice.account
		}
		i := slices.IndexFunc(out, func(c pickChoice) bool {
			other := c.identity
			if other == "" {
				other = c.account
			}
			return other == key
		})
		if i < 0 {
			out = append(out, choice)
			continue
		}
		if choice.account == current || out[i].account != current && out[i].native && !choice.native {
			out[i] = choice
		}
	}
	return out
}
