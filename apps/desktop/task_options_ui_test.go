package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: the model and computer menus both grey from GET /api/task-options's cells, and say why.
// The model menu picks in three columns (厂商 → 模型 → 推理强度) like the task page's.
func TestTaskOptionsMenus(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	low, med, high, home := "low", "medium", "high", "example-userdeMacBook-Pro"
	tiers := []*string{&low, &med, &high}
	anthropic, openai, qwen := "anthropic", "openai", "qwen"
	o := heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: &anthropic, Efforts: tiers},
			{Choice: "openai/gpt-6.1-sol", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-6.1-sol"}, Label: "GPT-6.1-Sol", Maker: &openai, Efforts: tiers},
			{Choice: "local/qwen36-heretic-heya", Selection: heyaapi.ModelRef{NS: "local", ID: "qwen36-heretic-heya"}, Label: "Qwen3.6 Heretic", Maker: &qwen, Efforts: []*string{nil}, Local: &home},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "ExampleMacBook-Pro", Self: true}, {ID: "d_1", Name: "example-userdeMacBook-Pro"}},
	}
	for _, e := range tiers {
		o.Cells = append(o.Cells,
			heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: e, Computer: "local", State: "ready", Billing: "subscription"},
			heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: e, Computer: "d_1", State: "ready", Billing: "subscription"},
			heyaapi.TaskCell{Choice: "openai/gpt-6.1-sol", Effort: e, Computer: "local", State: "ready", Billing: "subscription"},
			heyaapi.TaskCell{Choice: "openai/gpt-6.1-sol", Effort: e, Computer: "d_1", State: "blocked", Why: "model-missing"})
	}
	o.Cells = append(o.Cells,
		heyaapi.TaskCell{Choice: "local/qwen36-heretic-heya", Computer: "local", State: "blocked", Why: "model-missing"},
		heyaapi.TaskCell{Choice: "local/qwen36-heretic-heya", Computer: "d_1", State: "ready", Billing: "free"})
	h := newTestApp(t, &testAPI{computers: sampleComputers()}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	tt := h.main(t)
	shot := func(name string, want ...string) {
		tt.Frame()
		tt.Frame()
		for _, label := range want {
			mustLabel(t, tt, label)
		}
		if dir != "" {
			saveShot(t, tt, filepath.Join(dir, name))
		}
	}
	h.a.newModel = taskModelPick{"anthropic/claude-opus-5-5", "claude-opus-5-5", "medium"}
	h.a.computerMenu = true
	shot("1-opus-computers.png", "ExampleMacBook-Pro", "example-userdeMacBook-Pro", "当前主机")
	h.a.computerMenu = false
	h.a.newModel = taskModelPick{"local/qwen36-heretic-heya", "qwen36-heretic-heya", ""}
	h.a.computerMenu = true
	shot("2-qwen-computers.png", "没有这个模型或尚未登录")
	h.a.computerMenu = false

	// The model menu is now three columns: makers first, then the maker's
	// models; only the picked maker's models are in the second column.
	h.a.newModel = taskModelPick{"anthropic/claude-opus-5-5", "claude-opus-5-5", "medium"}
	h.a.newComputer, h.a.newComputerName = "d_1", "example-userdeMacBook-Pro"
	h.a.seatMenu = true
	shot("3-home-models.png", "全部", "思考深度", "Anthropic", "OpenAI", "Qwen", "Opus 5.5", "低", "中", "高")
	if hasLabel(tt, "GPT-6.1-Sol") || hasLabel(tt, "Qwen3.6 Heretic") {
		t.Error("模型列只该列所选厂家的模型")
	}
	// Each model says how it bills under its name, after how much it reads (no size here: 未知, 需求屏 10).
	mustLabel(t, tt, "一次能读多少：未知 · 订阅")
	// On this computer OpenAI has no usable cell: its model row is grey with why.
	mustClick(t, tt, "OpenAI")
	shot("4-openai-blocked.png", "GPT-6.1-Sol", "没有这个模型或尚未登录")
	// Qwen on this computer has a free cell; with only a null effort there is
	// no tier column, so clicking its one model row is the whole pick.
	mustClick(t, tt, "Qwen")
	shot("5-qwen-models.png", "Qwen3.6 Heretic")
}

func TestEmptyTaskOptionsUseLegacySeats(t *testing.T) {
	a := &App{}
	nonempty := heyaapi.TaskOptions{Models: []heyaapi.TaskOptionModel{{Choice: "anthropic/claude-opus-5-5"}}}
	a.applyTaskOptions(nonempty, nil)
	if a.taskOptions == nil {
		t.Fatal("model catalog should enable the model menu")
	}
	a.applyTaskOptions(heyaapi.TaskOptions{}, nil)
	if a.taskOptions != nil {
		t.Fatal("empty catalog should use legacy seats")
	}
	a.applyTaskOptions(nonempty, nil)
	a.applyTaskOptions(heyaapi.TaskOptions{}, errors.New("timeout"))
	if a.taskOptions == nil {
		t.Fatal("a passing failure must keep the last table, not flip to the old menu")
	}
}

//: on Auto a metered tier is still pickable; picking it pins the computer that bills it, and the send asks.
// In the three-column menu  the null tier has a readable name and its row just says 按量.
func TestAutoPicksMeteredPinsComputer(t *testing.T) {
	deepseek, low := "deepseek", "low"
	o := heyaapi.TaskOptions{
		Models:    []heyaapi.TaskOptionModel{{Choice: "deepseek/deepseek-v4-pro", Selection: heyaapi.ModelRef{NS: "deepseek", ID: "deepseek-v4-pro"}, Label: "DeepSeek V4 Pro", Maker: &deepseek, Efforts: []*string{nil, &low}}},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "ExampleMacBook-Pro", Self: true}, {ID: "d_1", Name: "example-userdeMacBook-Pro"}},
		Cells: []heyaapi.TaskCell{
			{Choice: "deepseek/deepseek-v4-pro", Computer: "d_1", State: "blocked", Why: "model-missing"},
			{Choice: "deepseek/deepseek-v4-pro", Computer: "local", State: "metered-consent", Billing: "metered"},
			{Choice: "deepseek/deepseek-v4-pro", Effort: &low, Computer: "local", State: "ready"},
			{Choice: "deepseek/deepseek-v4-pro", Effort: &low, Computer: "d_1", State: "blocked", Why: "model-missing"},
		},
	}
	h := newTestApp(t, &testAPI{computers: sampleComputers()}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	tt := h.main(t)
	h.a.newModel = taskModelPick{"deepseek/deepseek-v4-pro", "deepseek-v4-pro", "low"}
	h.a.seatMenu = true
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "思考深度")
	mustLabel(t, tt, "默认")
	mustLabel(t, tt, "按量")
	if hasLabel(tt, "按量 · ExampleMacBook-Pro") {
		t.Error("按量说明不该带电脑名（电脑名在运行设备 chip 上看）")
	}
	for i := 0; i < 2 && h.a.newComputer == ""; i++ {
		if err := tt.Click("按量"); err != nil {
			t.Log(err)
		}
		tt.Frame()
	}
	if h.a.newComputer != "local" || h.a.newComputerName != "ExampleMacBook-Pro" || h.a.newModel.seat != "deepseek/deepseek-v4-pro" || h.a.newModel.effort != "" {
		t.Fatalf("picking metered on Auto should pin this computer and take the null tier, got computer %q/%q model %+v", h.a.newComputer, h.a.newComputerName, h.a.newModel)
	}
	if h.a.seatMenu || h.a.browse.open {
		t.Error("选完该收起菜单，并让下次打开重新对焦")
	}
	if cell := o.Cell("deepseek/deepseek-v4-pro", "", h.a.taskComputer()); cell.State != "metered-consent" {
		t.Fatalf("send should still ask before metered, cell %+v", cell)
	}
}

//: the new task model menu uses the three-column picker like the task
// page's: makers, then one row per model, then tiers light to heavy. Tiers the
// cells block are grey with why; a null tier among real ones has a readable
// name ("默认"), sorts after every named tier, and its metered row just says 按量.
func TestTaskModelMenuThreeColumns(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	str := func(s string) *string { return &s }
	anthropic, openai, deepseek := "anthropic", "openai", "deepseek"
	// Deliberately scrambled: the menu must sort to low, medium, high, xhigh, max, then 默认.
	efforts := []*string{str("high"), str("low"), str("max"), str("medium"), str("xhigh"), nil}
	o := heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: &anthropic, Efforts: efforts},
			{Choice: "openai/gpt-6.1-sol", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-6.1-sol"}, Label: "GPT-6.1-Sol", Maker: &openai, Efforts: []*string{str("low"), str("high")}},
			{Choice: "deepseek/deepseek-v4-pro", Selection: heyaapi.ModelRef{NS: "deepseek", ID: "deepseek-v4-pro"}, Label: "DeepSeek V4 Pro", Maker: &deepseek, Efforts: []*string{str("low"), str("high")}},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "ExampleMacBook-Pro", Self: true}, {ID: "d_1", Name: "example-userdeMacBook-Pro"}},
	}
	for _, e := range []string{"low", "medium", "high", "xhigh"} {
		o.Cells = append(o.Cells,
			heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: &e, Computer: "local", State: "ready", Billing: "subscription"},
			heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: &e, Computer: "d_1", State: "ready", Billing: "subscription"})
	}
	o.Cells = append(o.Cells,
		// The null effort is the metered account on Auto.
		heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Computer: "local", State: "metered-consent", Billing: "metered"},
		heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Computer: "d_1", State: "blocked", Why: "model-missing"},
		// max is blocked everywhere, so its tier row must be grey with why.
		heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: str("max"), Computer: "local", State: "blocked", Why: "effort-unsupported"},
		heyaapi.TaskCell{Choice: "anthropic/claude-opus-5-5", Effort: str("max"), Computer: "d_1", State: "blocked", Why: "effort-unsupported"})
	for _, choice := range []string{"openai/gpt-6.1-sol", "deepseek/deepseek-v4-pro"} {
		for _, e := range []string{"low", "high"} {
			o.Cells = append(o.Cells, heyaapi.TaskCell{Choice: choice, Effort: &e, Computer: "local", State: "ready"})
		}
	}
	h := newTestApp(t, &testAPI{computers: sampleComputers()}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	tt := h.main(t)
	// Open on OpenAI, then walk the three columns to Anthropic's Opus.
	h.a.newModel = taskModelPick{"openai/gpt-6.1-sol", "gpt-6.1-sol", "low"}
	h.a.seatMenu = true
	tt.Frame()
	tt.Frame()

	// First column: the makers. Second: the maker whose models are shown.
	for _, label := range []string{"全部", "思考深度", "Anthropic", "OpenAI", "DeepSeek"} {
		mustLabel(t, tt, label)
	}
	mustLabel(t, tt, "GPT-6.1-Sol")
	if hasLabel(tt, "Opus 5.5") {
		t.Error("第二列只该列所选厂家的模型")
	}
	mustClick(t, tt, "Anthropic")
	tt.Frame()
	mustClick(t, tt, "Opus 5.5")
	tt.Frame()
	if h.a.seatMenu == false {
		t.Error("点模型只是展开强度，不该直接选完")
	}
	// Third column: low, medium, high, xhigh, max, then 默认 (the null tier);
	// the metered row just says 按量 and max is grey with why.
	texts := tt.Texts()
	at := func(s string) int {
		for i, text := range texts {
			if text == s {
				return i
			}
		}
		return -1
	}
	// 默认 also labels the dispatch/usage chips above the menu, so the tier row
	// is the last one drawn.
	lastAt := func(s string) int {
		idx := -1
		for i, text := range texts {
			if text == s {
				idx = i
			}
		}
		return idx
	}
	defaultAt := lastAt("默认")
	if defaultAt < 0 {
		t.Error("空强度该有可读的名字「默认」")
	}
	if at("按量") < 0 {
		t.Error("按量强度该写「按量」")
	}
	if hasLabel(tt, "按量 · ExampleMacBook-Pro") {
		t.Error("按量说明不该带电脑名（电脑名在运行设备 chip 上看）")
	}
	if at("不支持这个强度") < 0 {
		t.Error("被挡的 max 强度该灰掉并写原因")
	}
	order := []string{"低", "中", "高", "很高", "最高"}
	prev := -1
	for _, tier := range order {
		i := at(tier)
		if i < 0 {
			t.Errorf("第三列缺强度 %s：%q", tier, texts)
			continue
		}
		if prev >= 0 && i < prev {
			t.Errorf("强度没按顺序排：%s 出现在前一个之前（%q）", tier, texts)
		}
		prev = i
	}
	maxAt := at("最高")
	if maxAt < 0 || defaultAt < 0 {
		t.Errorf("没找到「最高」或「默认」：%q", texts)
	} else if defaultAt < maxAt {
		t.Errorf("空强度「默认」该排在 max 之后：%q", texts)
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "new-task-model-menu.png"))
	}

	// Clicking the metered tier pins that computer, though Auto never bills by itself.
	mustClick(t, tt, "按量")
	tt.Frame()
	if h.a.newComputer != "local" || h.a.newComputerName != "ExampleMacBook-Pro" {
		t.Fatalf("点按量强度该钉住那台电脑，得到 %q/%q", h.a.newComputer, h.a.newComputerName)
	}
	if h.a.newModel.seat != "anthropic/claude-opus-5-5" || h.a.newModel.effort != "" || h.a.seatMenu || h.a.browse.open {
		t.Fatalf("点按量强度该选上空强度并收起菜单：%+v menu=%v browse=%+v", h.a.newModel, h.a.seatMenu, h.a.browse)
	}
	if cell := o.Cell("anthropic/claude-opus-5-5", "", h.a.taskComputer()); cell.State != "metered-consent" {
		t.Fatalf("发送前该照旧确认按量：%+v", cell)
	}
}
