package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

func pickerTestChoices() []pickChoice {
	tiers := []string{"low", "medium", "high"}
	return []pickChoice{
		{account: "sub", accountLabel: "Claude 订阅", maker: "anthropic", makerLabel: "Anthropic", model: "claude-opus-5-5", name: "Opus 5.5", tiers: tiers, defaultTier: "medium"},
		{account: "sub", accountLabel: "Claude 订阅", maker: "anthropic", makerLabel: "Anthropic", model: "claude-haiku-5-5", name: "Haiku 5.5", off: true, offNote: "模型已暂停"},
		{account: "ds", accountLabel: "DeepSeek API", maker: "deepseek", makerLabel: "DeepSeek", model: "deepseek-flash", name: "DeepSeek V4.1 Flash", tiers: tiers, defaultTier: "high", mark: "按量"},
		{account: "ds", accountLabel: "DeepSeek API", maker: "deepseek", makerLabel: "DeepSeek", model: "deepseek-pro", name: "DeepSeek V4 Pro", tiers: tiers, defaultTier: "high", mark: "按量"},
	}
}

// The one picker ( 第 2 批): search across makers, stars and the models
// used last above the list, 全部 on the left, 思考深度 below, 管理模型… at the foot.
func TestModelPickerFindsStarsAndRemembers(t *testing.T) {
	prefs := &modelPrefs{file: filepath.Join(t.TempDir(), "model-picks.json")}
	var picked []pickAt
	managed := 0
	browse := pickerBrowse{}
	menu := pickMenu{choices: pickerTestChoices(), at: pickAt{"sub", "claude-opus-5-5", "medium"}, prefs: prefs,
		manage: func() { managed++ }, pick: func(at pickAt, _ bool) { picked = append(picked, at) }}
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		pickSteps(c, &browse, menu)
	}, 680, 520)
	tt.Frame()
	// Opens on the maker in use; another maker's models wait for it or 全部.
	for _, label := range []string{"全部", "Anthropic", "DeepSeek", "Opus 5.5", "Haiku 5.5", "模型已暂停", "思考深度", "越高越慢、越费额度", "管理模型…"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "DeepSeek V4 Pro") {
		t.Fatal("another maker's models listed before 全部")
	}
	mustClick(t, tt, "全部")
	tt.Frame()
	mustLabel(t, tt, "DeepSeek V4 Pro")

	// The search looks through every maker: model, maker or account.
	browse.query = "flash"
	tt.Frame()
	if !hasLabel(tt, "DeepSeek V4.1 Flash") || hasLabel(tt, "DeepSeek V4 Pro") || hasLabel(tt, "Opus 5.5") {
		t.Fatalf("search flash: %q", tt.Texts())
	}
	browse.query = "claude 订阅"
	tt.Frame()
	if !hasLabel(tt, "Opus 5.5") || hasLabel(tt, "DeepSeek V4.1 Flash") {
		t.Fatal("search by account")
	}
	browse.query = "nothing-like-it"
	tt.Frame()
	mustLabel(t, tt, "没有找到「nothing-like-it」")
	browse.query = ""
	tt.Frame()

	// A star, then a pick: both show above the list, and stay for the next run.
	mustClick(t, tt, "加收藏 · DeepSeek V4 Pro")
	tt.Frame()
	mustLabel(t, tt, "取消收藏 · DeepSeek V4 Pro")
	mustLabel(t, tt, "收藏 · DeepSeek V4 Pro") // the quick chip
	mustClick(t, tt, "DeepSeek V4.1 Flash")
	tt.Frame()
	if len(picked) == 0 || picked[len(picked)-1].model != "deepseek-flash" {
		t.Fatalf("flash not picked: %+v", picked)
	}
	mustLabel(t, tt, "最近用过 · DeepSeek V4.1 Flash")
	again := &modelPrefs{file: prefs.file}
	if got := again.recent(); len(got) == 0 || got[0] != "deepseek/deepseek v4.1 flash" {
		t.Fatalf("recent not kept: %v", got)
	}
	if !again.isStarred("deepseek/deepseek v4 pro") {
		t.Fatal("star not kept")
	}
	// A quick chip picks as its row does.
	mustClick(t, tt, "收藏 · DeepSeek V4 Pro")
	tt.Frame()
	if picked[len(picked)-1].model != "deepseek-pro" {
		t.Fatalf("starred chip did not pick: %+v", picked[len(picked)-1])
	}
	mustClick(t, tt, "管理模型…")
	if managed != 1 {
		t.Fatal("管理模型… did not open the settings")
	}
	// An off model is not offered as recent or starred.
	prefs.star("anthropic/haiku 5.5", true)
	tt.Frame()
	if hasLabel(tt, "收藏 · Haiku 5.5") {
		t.Fatal("an off model offered as starred")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			name := "model-picker-light.png"
			if dark {
				name = "model-picker-dark.png"
			}
			saveShot(t, tt, filepath.Join(dir, name))
		}
	}
}

// Without prefs (none passed) there are no stars and no quick line.
func TestModelPickerWithoutPrefs(t *testing.T) {
	browse := pickerBrowse{}
	tt := ui.NewTester(func(c *ui.Context) {
		pickSteps(c, &browse, pickMenu{choices: pickerTestChoices(), at: pickAt{"sub", "claude-opus-5-5", "medium"}, pick: func(pickAt, bool) {}})
	}, 680, 520)
	tt.Frame()
	if hasLabel(tt, "加收藏 · Opus 5.5") || hasLabel(tt, "管理模型…") {
		t.Fatal("stars or 管理模型… without prefs or manage")
	}
}

// Two makers' models said alike stay apart: chosen, starred and remembered
// each on its own; another maker drops the model shown below, so its tiers
// cannot pick the old one.
func TestModelPickerKeepsMakersApart(t *testing.T) {
	tiers := []string{"low", "high"}
	choices := []pickChoice{
		{account: "a", accountLabel: "甲", maker: "openai", makerLabel: "OpenAI", model: "gpt-x", name: "GPT-X", tiers: tiers},
		{account: "b", accountLabel: "乙", maker: "other", makerLabel: "Other", model: "relay/gpt-x", name: "GPT-X", tiers: tiers},
	}
	prefs := &modelPrefs{}
	var picked []pickAt
	browse := pickerBrowse{}
	menu := pickMenu{choices: choices, at: pickAt{"a", "gpt-x", "low"}, prefs: prefs, stage: true,
		pick: func(at pickAt, _ bool) { picked = append(picked, at) }}
	tt := ui.NewTester(func(c *ui.Context) { pickSteps(c, &browse, menu) }, 680, 520)
	tt.Frame()
	if browse.model != "openai/gpt-x" {
		t.Fatalf("opened on %q", browse.model)
	}
	mustLabel(t, tt, "思考深度")
	// Another maker: the tiers below go until one of its models is chosen.
	mustClick(t, tt, "Other")
	tt.Frame()
	if browse.model != "" || hasLabel(tt, "思考深度") {
		t.Fatal("the old maker's tiers stay under another maker")
	}
	mustClick(t, tt, "GPT-X")
	tt.Frame()
	if browse.model != "other/gpt-x" {
		t.Fatalf("chose %q", browse.model)
	}
	mustClick(t, tt, "高")
	tt.Frame()
	if len(picked) != 1 || picked[0].account != "b" || picked[0].model != "relay/gpt-x" {
		t.Fatalf("picked the other maker's model: %+v", picked)
	}
	// Chosen while searching across makers, then back to this maker: its tiers go.
	browse.query = "gpt"
	tt.Frame()
	browse.model = "openai/gpt-x"
	mustClick(t, tt, "Other")
	tt.Frame()
	if browse.model != "" || hasLabel(tt, "思考深度") {
		t.Fatalf("another maker's tiers stay after the search: %q", browse.model)
	}
	browse.model = "other/gpt-x"
	mustClick(t, tt, "加收藏 · GPT-X")
	if !prefs.isStarred("other/gpt-x") || prefs.isStarred("openai/gpt-x") {
		t.Fatalf("star spilled over: %v", prefs.starred())
	}
	if got := prefs.recent(); len(got) != 1 || got[0] != "other/gpt-x" {
		t.Fatalf("recent: %v", got)
	}
}

// A task's group is its Agent · provider; the model, always pickLabel's last part, is not in it.
func TestSeatGroupLabel(t *testing.T) {
	model, qwen := "claude-opus-5-5", "qmodel_latest"
	for _, tc := range []struct {
		seat heyaapi.Seat
		want string
	}{
		{heyaapi.Seat{Label: "Claude Code · Claude 订阅 · Opus 5.5", Model: &model}, "Claude Code · Claude 订阅"},
		{heyaapi.Seat{Label: "Claude Code · Opus 5.5", Model: &model}, "Claude Code"},
		{heyaapi.Seat{Label: "Qwen Code · Qwen4 Max 预览", Model: &qwen}, "Qwen Code"},
		{heyaapi.Seat{Label: "pi · 小浣熊 · GLM-5-3", Model: &qwen}, "pi · 小浣熊"},
		{heyaapi.Seat{Label: "干活", Adapter: "claude"}, "Claude"},
		{heyaapi.Seat{Label: "本地", Adapter: "native-api"}, "本地"},
	} {
		if got := seatGroupLabel(tc.seat); got != tc.want {
			t.Errorf("%q: got %q want %q", tc.seat.Label, got, tc.want)
		}
	}
}

// 最近用过 and 收藏 know a model by its maker in every menu, also where it is
// listed under an Agent · provider; a row with a provider line still says 按量.
func TestModelPickerSectionKeepsPrefs(t *testing.T) {
	prefs := &modelPrefs{}
	prefs.star("anthropic/opus 5.5", true)
	choices := []pickChoice{
		{account: "sub", maker: "anthropic", makerLabel: "Anthropic", section: "via:Claude Code · 订阅", sectionLabel: "Claude Code · 订阅", model: "opus", name: "Opus 5.5"},
		{account: "api", maker: "anthropic", makerLabel: "Anthropic", section: "via:Claude Code · API", sectionLabel: "Claude Code · API", model: "opus", name: "Opus 5.5", mark: "按量", via: "API"},
	}
	browse := pickerBrowse{}
	tt := ui.NewTester(func(c *ui.Context) {
		pickSteps(c, &browse, pickMenu{choices: choices, at: pickAt{"sub", "opus", ""}, prefs: prefs, pick: func(pickAt, bool) {}})
	}, 680, 520)
	tt.Frame()
	mustLabel(t, tt, "Claude Code · 订阅")
	mustLabel(t, tt, "Claude Code · API")
	mustLabel(t, tt, "收藏 · Opus 5.5")
	if browse.model != "via:Claude Code · 订阅/opus 5.5" {
		t.Fatalf("opened on %q", browse.model)
	}
	mustClick(t, tt, "全部")
	tt.Frame()
	mustLabel(t, tt, "API · 按量")
}

// A model that runs only on an account billed by use says so, though its
// cell carries no billing; one ready on a subscription says that.
func TestExactBillingSaysMetered(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	effort := "high"
	a.taskOptions = &heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{{Choice: "deepseek/pro", Label: "DeepSeek V4 Pro", Efforts: []*string{&effort}}, {Choice: "anthropic/opus", Label: "Opus 5.5", Efforts: []*string{&effort}}},
		Cells: []heyaapi.TaskCell{
			{Choice: "deepseek/pro", Effort: &effort, Computer: "local", State: "metered-consent"},
			{Choice: "anthropic/opus", Effort: &effort, Computer: "local", State: "ready", Billing: "subscription"},
		},
	}
	a.newComputer = "local"
	if got := a.exactBilling(a.taskOptions.Models[0]); got != agentBilling("metered") {
		t.Fatalf("metered-consent: %q", got)
	}
	if got := a.exactBilling(a.taskOptions.Models[1]); got != agentBilling("subscription") {
		t.Fatalf("subscription: %q", got)
	}
	// Auto: blocked here, billed by use on another computer.
	a.taskOptions.Computers = []heyaapi.TaskOptionComputer{{ID: "local", Name: "这台", Self: true}, {ID: "d_1", Name: "家里"}}
	a.taskOptions.Cells = []heyaapi.TaskCell{
		{Choice: "deepseek/pro", Effort: &effort, Computer: "local", State: "blocked", Why: "computer-full"},
		{Choice: "deepseek/pro", Effort: &effort, Computer: "d_1", State: "metered-consent"},
	}
	a.newComputer = ""
	if got := a.exactBilling(a.taskOptions.Models[0]); got != agentBilling("metered") {
		t.Fatalf("auto onto a metered computer: %q", got)
	}
}
