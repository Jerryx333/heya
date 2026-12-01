package main

import (
	"os"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestNewTaskPicksMakerModelTier: the Agent chip's menu picks in
// three steps, maker → model → tier; one model sits on one row however many
// accounts offer it, sends with the task, leaves the seats' own untouched,
// stays for the next task and after a restart, unless 仅此一次 is ticked.
func TestNewTaskPicksMakerModelTier(t *testing.T) {
	str := func(s string) *string { return &s }
	tiers := []string{"low", "medium", "high", "xhigh", "max"}
	opus := heyaapi.ModelOption{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: tiers}
	fable := heyaapi.ModelOption{ID: "claude-fable-5-2", Label: "Fable 5.2", Efforts: tiers}
	api := &testAPI{seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "claude-opus", Label: "Claude Code · Claude 订阅 · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "claude-api", Label: "Claude Code · Claude 官方 API · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "codex", Label: "Codex · ChatGPT 订阅 · GPT-6-Astra", Adapter: "codex", Model: str("gpt-6-astra"), Effort: str("high"), CanLead: true},
			{Name: "local-qwen", Label: "Claude Code · local-qwen · Qwen3.6 Heretic", Adapter: "claude", Local: true, Model: str("qwen36"), CanLead: true},
			{Name: "deepseek-lead", Label: "Claude Code · DeepSeek 官方 · DeepSeek V4 Pro", Adapter: "claude", Model: str("deepseek-v4-pro"), Effort: str("high"), CanLead: true},
		},
		Main: &heyaapi.MainSeat{Seat: "claude-opus", Label: "Opus 5.5"},
		Models: heyaapi.SeatModels{
			Claude: []heyaapi.ModelOption{{ID: "opus", Label: "opus", Efforts: tiers}, opus, fable},
			Codex:  []heyaapi.ModelOption{{ID: "gpt-6-astra", Label: "GPT-6-Astra", Efforts: append(tiers, "ultra")}, {ID: "gpt-plain", Label: "GPT-Plain"}},
			Seats: map[string][]heyaapi.ModelOption{
				"claude-api": {opus, fable},
				"local-qwen": {{ID: "qwen36", Label: "Qwen3.6 Heretic"}},
				"deepseek-lead": {{ID: "deepseek-v4-pro", Label: "DeepSeek V4 Pro", Efforts: []string{"low", "high", "max"}, DefaultEffort: str("high")},
					{ID: "deepseek-flash", Label: "DeepSeek V4.1 Flash", Efforts: []string{"low", "high", "max"}, DefaultEffort: str("high")}},
			},
		},
	}}
	h := newTestApp(t, api, true)
	h.a.seatFile = t.TempDir() + "/seat"
	h.waitReady(t)
	h.waitUntil(t, "座位", func(s appstate.Snapshot) bool { return len(s.SeatModels.Claude) > 0 && s.MainSeat != nil })
	tt := h.main(t)
	tt.Frame()
	send := func(text string) heyaapi.CreateTaskRequest {
		t.Helper()
		api.mu.Lock()
		n := len(api.creates)
		api.mu.Unlock()
		h.a.newDraft = text
		tt.Frame()
		mustClick(t, tt, "发送")
		h.waitUntil(t, text, func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.creates) == n+1
		})
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.creates[n]
	}
	open := func(chip string) {
		t.Helper()
		mustClick(t, tt, chip)
		tt.Frame()
	}

	// Default opens on what it runs on: the Main chat's maker, model and tier.
	// One model is one row, its accounts under the tiers; an alias says it
	// follows the newest; a model with no tier on a tiered seat is not listed.
	mustLabel(t, tt, "模型 · 默认")
	open("模型 · 默认")
	for _, label := range []string{"全部", "思考深度", "Anthropic", "OpenAI", "Qwen", "DeepSeek", "Opus", "最新", "Opus 5.5", "Fable 5.2", "中", "账号", "Claude 订阅", "Claude 官方 API", "仅本任务"} {
		mustLabel(t, tt, label)
	}
	if n := countLabel(tt, "Opus 5.5"); n != 1 {
		t.Errorf("两个账号都有 Opus 5.5，模型列该只有一行，有 %d 行", n)
	}
	if tt.HasText("DeepSeek V4 Pro") || tt.HasText("GPT-6-Astra") {
		t.Error("只该列所选厂家的模型")
	}
	if out := os.Getenv("SHOT"); out != "" {
		h.a.newDraft = "用 Fable 做"
		tt.Frame()
		saveShot(t, tt, out)
	}
	mustClick(t, tt, "Fable 5.2")
	tt.Frame()
	mustLabel(t, tt, "模型 · Fable 5.2 · 中")
	mustClick(t, tt, "高")
	tt.Frame()
	mustLabel(t, tt, "模型 · Fable 5.2 · 高")
	if h.a.seatMenu {
		t.Error("选了强度菜单该收起")
	}
	first := send("用 Fable 做")
	if first.Seat != "claude-opus" || first.Model != "claude-fable-5-2" || first.Effort != "high" {
		t.Fatalf("这一单的模型没带上：%+v", first)
	}
	api.mu.Lock()
	switches := len(api.switches)
	api.mu.Unlock()
	if switches != 0 {
		t.Error("只给这一单选模型，不该改座位的模型")
	}
	// It stays for the next task, also after a restart.
	mustLabel(t, tt, "模型 · Fable 5.2 · 高")
	h.a.newSeat, h.a.newModel = "x", taskModelPick{}
	h.a.loadSeat()
	h.a.selectNew()
	tt.Frame()
	mustLabel(t, tt, "模型 · Fable 5.2 · 高")

	// Another maker lists its own models only, with the tiers it takes.
	open("模型 · Fable 5.2 · 高")
	mustClick(t, tt, "DeepSeek")
	tt.Frame()
	// Fable 5.2 stays only as 最近用过, above the list.
	if countLabel(tt, "Fable 5.2") > 1 || !hasLabel(tt, "最近用过") {
		t.Error("换了厂家还列着 Anthropic 的模型")
	}
	if hasLabel(tt, "思考深度") {
		t.Error("换了厂家还留着 Anthropic 模型的强度")
	}
	mustClick(t, tt, "DeepSeek V4.1 Flash")
	tt.Frame()
	mustLabel(t, tt, "模型 · DeepSeek V4.1 Flash · 高")
	if hasLabel(tt, "中") {
		t.Error("DeepSeek 只有 low、high、max，不该列 medium")
	}
	mustClick(t, tt, "最高")
	tt.Frame()
	mustLabel(t, tt, "模型 · DeepSeek V4.1 Flash · 最高")
	request := heyaapi.CreateTaskRequest{Prompt: "x"}
	h.a.withTaskModel(h.a.state.Snapshot(), &request)
	if request.Seat != "deepseek-lead" || request.Model != "deepseek-flash" || request.Effort != "max" {
		t.Errorf("DeepSeek 这一单的模型没带上：%+v", request)
	}

	// A local model takes no tier: picking it is the last step.
	open("模型 · DeepSeek V4.1 Flash · 最高")
	mustClick(t, tt, "Qwen")
	tt.Frame()
	mustClick(t, tt, "Qwen3.6 Heretic")
	tt.Frame()
	mustLabel(t, tt, "模型 · Qwen3.6 Heretic")
	if h.a.seatMenu {
		t.Error("不分强度的模型选了就该收起")
	}

	// Back on Anthropic the model starts on its account's own tier; another
	// account of it is one more tap, under the tiers.
	open("模型 · Qwen3.6 Heretic")
	mustClick(t, tt, "Anthropic")
	tt.Frame()
	mustClick(t, tt, "Opus 5.5")
	tt.Frame()
	mustLabel(t, tt, "模型 · Opus 5.5 · 中")
	mustClick(t, tt, "Claude 官方 API")
	tt.Frame()
	mustLabel(t, tt, "模型 · Opus 5.5 · 中")
	if h.a.newSeat != "claude-api" {
		t.Errorf("点账号该换到那个账号：%q", h.a.newSeat)
	}
	h.a.seatMenu = false
	tt.Frame()

	// 仅此一次: this task goes on the pick, the next is back on the one kept.
	open("模型 · Opus 5.5 · 中")
	mustClick(t, tt, "仅本任务")
	tt.Frame()
	mustLabel(t, tt, "模型 · Opus 5.5 · 中 · 仅本任务")
	mustClick(t, tt, "OpenAI")
	tt.Frame()
	if tt.HasText("GPT-Plain") {
		t.Error("不带档位的模型不该列出：开任务没法说「不要档位」，会沿用座位的档位")
	}
	mustClick(t, tt, "GPT-6-Astra")
	tt.Frame()
	mustClick(t, tt, "极高")
	tt.Frame()
	mustLabel(t, tt, "模型 · GPT-6-Astra · 极高 · 仅本任务")
	once := send("只这一次用 Codex")
	if once.Seat != "codex" || once.Model != "gpt-6-astra" || once.Effort != "ultra" {
		t.Fatalf("仅此一次的模型没带上：%+v", once)
	}
	tt.Frame()
	mustLabel(t, tt, "模型 · Fable 5.2 · 高")
	if h.a.seatOnce {
		t.Error("仅此一次发完该关掉")
	}

	// Default again sends no model.
	open("模型 · Fable 5.2 · 高")
	mustClick(t, tt, "Opus 5.5 · 中") // the Default row says the Main chat's
	tt.Frame()
	mustLabel(t, tt, "模型 · 默认")
	if second := send("照常"); second.Seat != "" || second.Model != "" || second.Effort != "" {
		t.Errorf("选回默认后不该带座位和模型：%+v", second)
	}
}

// A locked task keeps its seat's maker, so its own model goes with it: the
// lock names the seat, the Model chip the model on it.
func TestLockedTaskKeepsItsModel(t *testing.T) {
	str := func(s string) *string { return &s }
	tiers := []string{"low", "high"}
	a := &App{newSeat: "claude-opus", newModel: taskModelPick{"claude-opus", "claude-fable-5-2", "high"}}
	a.lock = newTaskLock{on: true, options: &heyaapi.TaskLockOptions{Makers: []heyaapi.TaskLockChoice{
		{Maker: "anthropic", Label: "Anthropic", Lead: []string{"claude-opus"}}}}}
	snap := appstate.Snapshot{
		Seats: []heyaapi.Seat{{Name: "claude-opus", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("low"), CanLead: true}},
		SeatModels: heyaapi.SeatModels{Claude: []heyaapi.ModelOption{
			{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: tiers}, {ID: "claude-fable-5-2", Label: "Fable 5.2", Efforts: tiers}}},
	}
	request := heyaapi.CreateTaskRequest{Prompt: "x"}
	a.withTaskModel(snap, &request)
	if !a.lockRequest(&request, snap) || request.Seat != "claude-opus" || request.Model != "claude-fable-5-2" || request.Effort != "high" || request.Lock == nil {
		t.Fatalf("锁着的任务没带上这一单的模型：%+v", request)
	}
}

// A tier the account in use does not take goes to another, said by its row
// and with the menu left open on it, so a paid API is never picked unseen;
// each model sits under its own maker though its account offers another's
// (codex-sol 评审).
func TestPickerSaysAnotherAccountAndSortsByModel(t *testing.T) {
	str := func(s string) *string { return &s }
	sub := heyaapi.ModelOption{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: []string{"low", "medium", "high"}}
	paid := heyaapi.ModelOption{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: []string{"low", "medium", "high", "max"}}
	api := &testAPI{seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "sub", Label: "Claude Code · Claude 订阅 · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "paid", Label: "Claude Code · Claude 官方 API · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "mixed", Label: "Claude Code · 混合 · Qwen", Adapter: "claude", Model: str("qwen36"), CanLead: true},
		},
		Models: heyaapi.SeatModels{Seats: map[string][]heyaapi.ModelOption{"sub": {sub}, "paid": {paid},
			"mixed": {{ID: "qwen36", Label: "Qwen"}, {ID: "deepseek-v4-pro", Label: "DeepSeek V4 Pro"}}}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 3 })
	tt := h.main(t)
	h.a.newSeat = "sub"
	tt.Frame()
	mustClick(t, tt, "模型 · Opus 5.5 · 中")
	tt.Frame()
	mustLabel(t, tt, "Claude 官方 API")
	mustClick(t, tt, "最高")
	tt.Frame()
	if h.a.newSeat != "paid" || !h.a.seatMenu {
		t.Errorf("换到别的账号该留着菜单让人看到：座位 %q 菜单开着 %v", h.a.newSeat, h.a.seatMenu)
	}
	mustClick(t, tt, "DeepSeek")
	tt.Frame()
	mustLabel(t, tt, "DeepSeek V4 Pro")
	mustClick(t, tt, "Qwen")
	tt.Frame()
	if hasLabel(tt, "DeepSeek V4 Pro") {
		t.Error("DeepSeek 的模型不该列在 Qwen 下")
	}
}

// Two of one account's models said alike are two rows, each its own model
// (codex-sol 评审); alike on two accounts they are one.
func TestPickRowsKeepOneModelPerAccount(t *testing.T) {
	rows := pickRows([]pickChoice{
		{account: "sub", maker: "x", model: "a", name: "Shared", tiers: []string{"low"}},
		{account: "sub", maker: "x", model: "b", name: "Shared", tiers: []string{"low"}},
		{account: "api", maker: "x", model: "a2", name: "shared", tiers: []string{"low"}},
	})
	if len(rows) != 1 || len(rows[0].models) != 2 {
		t.Fatalf("该是两行：%+v", rows)
	}
	second := rows[0].models[1]
	if !second.has(pickAt{"sub", "b", "low"}) || second.choice("low", true, []string{"sub"}).model != "b" {
		t.Errorf("第二行该是 sub 的 b：%+v", second)
	}
	if first := rows[0].models[0]; len(first.choices) != 2 {
		t.Errorf("两个账号的同名模型该合成一行：%+v", first)
	}
}

// TestPeerTaskSelectionOpensModelMenu: a task another computer runs exactly has no seat here,
// so its model chip is New task's maker → model → tier menu over that computer's own table; a pick goes
// to PUT /api/tasks/<id>/seat as a selection, not as a seat.
func TestPeerTaskSelectionOpensModelMenu(t *testing.T) {
	str := func(value string) *string { return &value }
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	medium := "medium"
	opus := heyaapi.Selection{Model: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Effort: &medium}
	options := heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: str("anthropic"), Efforts: []*string{str("medium")}},
			{Choice: "openai/gpt-6.1-sol", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-6.1-sol"}, Label: "GPT-6.1-Sol", Maker: str("openai"), Efforts: []*string{str("high")}},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "B", Name: "Studio"}},
		Cells: []heyaapi.TaskCell{
			{Choice: "anthropic/claude-opus-5-5", Effort: str("medium"), Computer: "B", State: "ready"},
			{Choice: "openai/gpt-6.1-sol", Effort: str("high"), Computer: "B", State: "ready"},
		},
	}
	h.a.taskSelection = taskSelectionTable{options: &options, at: h.a.now()}
	task := heyaapi.Task{ID: 21, Status: "idle", Machine: "peer:B", Selection: &opus}
	h.a.taskModelMenu = true
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskModelChip(c, task, nil, h.a.state.Snapshot()) }, 900, 600)
	tt.Frame()
	mustLabel(t, tt, "Opus 5.5")
	mustClick(t, tt, "OpenAI")
	tt.Frame()
	mustClick(t, tt, "GPT-6.1-Sol")
	h.waitUntil(t, "模型换到那台", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.selectionSwitches) > 0
	})
	api.mu.Lock()
	switches := append([]string(nil), api.selectionSwitches...)
	api.mu.Unlock()
	if len(switches) != 1 || switches[0] != "21 openai/gpt-6.1-sol high" {
		t.Fatalf("该带上模型和强度换过去：%v", switches)
	}
}
