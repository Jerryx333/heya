package main

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// The fake heya's side of a provider's details: what it was asked and what
// to refuse with.
type fakeProviderDetail struct {
	mu        sync.Mutex
	keys      []string // "id key"
	modelAsks int
	models    []string
	agents    []string // "id claude,codex"
	deletes   []string
	refuseKey *heyaapi.AccountError
	refuseMod *heyaapi.AccountError
	refuseAg  *heyaapi.AccountError
	refuseDel *heyaapi.AccountError
}

var providerDetailOf sync.Map // *testAPI -> *fakeProviderDetail

func (f *testAPI) providerDetail() *fakeProviderDetail {
	v, _ := providerDetailOf.LoadOrStore(f, &fakeProviderDetail{models: []string{"deepseek-chat", "deepseek-reasoner"}})
	return v.(*fakeProviderDetail)
}

func (f *testAPI) ChangeAIProviderKey(_ context.Context, id, key string) error {
	d := f.providerDetail()
	d.mu.Lock()
	d.keys = append(d.keys, id+" "+key)
	refuse := d.refuseKey
	d.mu.Unlock()
	if refuse != nil {
		return refuse
	}
	p := f.providersData()
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.list.Providers {
		if p.list.Providers[i].ID == id {
			p.list.Providers[i].KeyMasked = "sk-••••" + key[len(key)-4:]
		}
	}
	return nil
}

func (f *testAPI) RefreshAIProviderModels(_ context.Context, id string) ([]string, error) {
	d := f.providerDetail()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.modelAsks++
	if d.refuseMod != nil {
		return nil, d.refuseMod
	}
	return append([]string(nil), d.models...), nil
}

func (f *testAPI) SetAIProviderAgents(_ context.Context, id string, agents []string) error {
	d := f.providerDetail()
	d.mu.Lock()
	d.agents = append(d.agents, id+" "+strings.Join(agents, ","))
	refuse := d.refuseAg
	d.mu.Unlock()
	if refuse != nil {
		return refuse
	}
	p := f.providersData()
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.list.Providers {
		if p.list.Providers[i].ID != id {
			continue
		}
		var bound []heyaapi.AIProviderBinding
		for _, agent := range agents {
			bound = append(bound, heyaapi.AIProviderBinding{Agent: agent, Account: id + "-" + agent})
		}
		p.list.Providers[i].Bound = bound
	}
	return nil
}

func (f *testAPI) DeleteAIProvider(_ context.Context, id string) error {
	d := f.providerDetail()
	d.mu.Lock()
	d.deletes = append(d.deletes, id)
	refuse := d.refuseDel
	d.mu.Unlock()
	if refuse != nil {
		return refuse
	}
	p := f.providersData()
	p.mu.Lock()
	defer p.mu.Unlock()
	p.list.Providers = slices.DeleteFunc(p.list.Providers, func(provider heyaapi.AIProvider) bool { return provider.ID == id })
	return nil
}

func (d *fakeProviderDetail) asked() (keys, agents, deletes []string, models int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.keys), slices.Clone(d.agents), slices.Clone(d.deletes), d.modelAsks
}

// openDeepSeek draws Settings → AI on 供应商 and opens DeepSeek's details.
func openDeepSeek(t *testing.T, api *testAPI) (*testApp, *ui.Tester) {
	t.Helper()
	h, tt := readyProviders(t, api)
	tt.Frame()
	mustClick(t, tt, "详情 DeepSeek")
	tt.Frame()
	if h.a.aiDetail.id != "deepseek" {
		t.Fatalf("› should open DeepSeek's details: %q", tt.Texts())
	}
	return h, tt
}

// › on a API provider row opens its details in place of the list; 供应商 in the
// path goes back. A subscription's › does nothing yet.
func TestAIProviderDetailOpensAndGoesBack(t *testing.T) {
	api := providersFixture(t)
	h, tt := openDeepSeek(t, api)
	for _, text := range []string{"DeepSeek", "按量付费", "密钥", "sk-••••3f9a", "换密钥", "模型", "拉一次模型清单", "能在哪些 Agent 里用", "Claude Code", "Codex", "没在用"} {
		mustFind(t, tt, text)
	}
	mustLabel(t, tt, "启用 DeepSeek")
	mustLabel(t, tt, "DeepSeek 的更多操作")
	if tt.HasText("Kimi") || tt.HasText("老中转") || tt.HasText("额度") {
		t.Fatalf("the details replace the list: %q", tt.Texts())
	}
	path, title := mustFind(t, tt, "回到供应商列表"), mustFind(t, tt, "DeepSeek")
	if path.X > title.X || path.Y > title.Y+20 {
		t.Fatal("the path 供应商 › DeepSeek is at the top left", path, title)
	}
	card, models := mustFind(t, tt, "能在哪些 Agent 里用"), mustFind(t, tt, "拉一次模型清单")
	if card.Y < models.Y {
		t.Fatal("the Agents block is under the models")
	}
	noFakeKey(t, tt)
	mustClick(t, tt, "回到供应商列表")
	tt.Frame()
	if h.a.aiDetail.id != "" || !tt.HasText("Kimi") || !tt.HasText("老中转") {
		t.Fatalf("供应商 goes back to the list: %q", tt.Texts())
	}
	mustClick(t, tt, "详情 Claude 订阅")
	tt.Frame()
	if !h.a.aiDetail.sub || h.a.aiDetail.id != "claude/default" {
		t.Fatal("a subscription's › opens its own details (第②b6步)")
	}
}

// 换密钥: a refused key says heya's words, keeps the old one and says no
// success; a good one empties the field, reads the list again and shows the
// new masked key. The key made up for this test is on no screen, in no log.
func TestAIProviderDetailChangesKey(t *testing.T) {
	var logs bytes.Buffer
	var logMu sync.Mutex
	logger := slog.New(slog.NewTextHandler(lockedWriter{&logs, &logMu}, nil))
	old := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(old) })
	api := providersFixture(t)
	h, tt := openDeepSeek(t, api)
	h.a.log = logger
	key := newKey(t)
	fake := api.providerDetail()
	fake.refuseKey = &heyaapi.AccountError{Code: "bad-key", Message: "密钥不对：拉取模型清单被拒绝（401）"}
	mustClick(t, tt, "换密钥")
	tt.Frame()
	mustClick(t, tt, "新的 API 密钥")
	tt.Type(key)
	tt.Frame()
	if h.a.aiDetail.key != key {
		t.Fatal("the field did not take the key")
	}
	mustClick(t, tt, "验一下并换")
	tt.Frame()
	if keys, _, _, _ := fake.asked(); len(keys) != 1 || keys[0] != "deepseek "+key {
		t.Fatalf("heya got %d keys", len(keys))
	}
	if h.a.aiDetail.key != "" {
		t.Fatal("the key stays in the field after it went to heya")
	}
	mustFind(t, tt, "密钥不对")
	mustFind(t, tt, "拉取模型清单被拒绝（401）")
	mustFind(t, tt, "旧密钥没变，给 Agent 的绑定也都保留。")
	mustFind(t, tt, "sk-••••3f9a")
	if tt.HasText("密钥换好了") {
		t.Fatal("no success after a refusal")
	}
	logMu.Lock()
	noKeyAnywhere(t, tt, key, logs.String())
	logMu.Unlock()

	fake.mu.Lock()
	fake.refuseKey = nil
	fake.mu.Unlock()
	p := api.providersData()
	p.mu.Lock()
	reads := p.reads
	p.mu.Unlock()
	mustClick(t, tt, "新的 API 密钥")
	tt.Type(key)
	tt.Frame()
	mustClick(t, tt, "验一下并换")
	tt.Frame()
	p.mu.Lock()
	read := p.reads > reads
	p.mu.Unlock()
	if !read || h.a.aiDetail.key != "" || h.a.aiDetail.keyOpen {
		t.Fatal("a changed key empties and closes the field and reads the list again")
	}
	mustFind(t, tt, "密钥换好了。")
	mustFind(t, tt, "sk-••••"+key[len(key)-4:])
	if tt.HasText("密钥不对") {
		t.Fatal("the old failure is gone")
	}
	logMu.Lock()
	noKeyAnywhere(t, tt, key, logs.String())
	logMu.Unlock()
	noFakeKey(t, tt)
}

// 拉一次模型清单 lists the ids heya got; a failure says heya's words.
func TestAIProviderDetailFetchesModels(t *testing.T) {
	api := providersFixture(t)
	_, tt := openDeepSeek(t, api)
	mustFind(t, tt, "添加和换密钥时会拉一次模型清单。点「拉一次模型清单」在这里看现在有哪些。")
	mustClick(t, tt, "拉一次模型清单")
	tt.Frame()
	chat, reasoner := mustFind(t, tt, "deepseek-chat"), mustFind(t, tt, "deepseek-reasoner")
	if reasoner.Y <= chat.Y {
		t.Fatal("the models in heya's order")
	}
	fake := api.providerDetail()
	fake.mu.Lock()
	fake.refuseMod = &heyaapi.AccountError{Code: "other", Message: "拉取模型清单没有成功"}
	fake.mu.Unlock()
	mustClick(t, tt, "拉一次模型清单")
	tt.Frame()
	mustFind(t, tt, "拉取模型清单没有成功")
	mustFind(t, tt, "deepseek-chat")
	if _, _, _, asks := fake.asked(); asks != 2 {
		t.Fatal("two fetches", asks)
	}
}

// 能在哪些 Agent 里用 is a block of switches, one row per
// Agent: Claude Code, Codex, then the direct one, always grey with its
// reason. Turning Codex on sends both at once. A switch that cannot be used
// is grey and its row says why — the last one on, an account in use, an
// interface the provider lacks — and clicking it sends nothing. A refusal
// (in use after all, the vendor's 403) leaves the switches as they were and
// says heya's words.
func TestAIProviderDetailAgents(t *testing.T) {
	api := providersFixture(t)
	h, tt := openDeepSeek(t, api)
	fake := api.providerDetail()
	deepseek := func() heyaapi.AIProvider { return *h.a.aiDetailProvider(h.a.state.ProvidersView()) }
	if got := h.a.aiDetailAgents(deepseek()); strings.Join(got, ",") != "claude" {
		t.Fatal("Claude Code is on, as bound", got)
	}
	// Three rows in order, each with its switch on its line.
	var last ui.Rect
	for i, name := range []string{"Claude Code", "Codex", "Heya 直连"} {
		row, sw := mustFind(t, tt, name), mustFind(t, tt, "给 "+name+" 用")
		if i > 0 && row.Y <= last.Y {
			t.Fatalf("%s should be under the row before", name)
		}
		if sw.X <= row.X || sw.Y > row.Y+24 || sw.Y+24 < row.Y {
			t.Fatalf("%s's switch is at its row's end: %v %v", name, row, sw)
		}
		last = row
	}
	heading := mustFind(t, tt, "能在哪些 Agent 里用")
	mustLabel(t, tt, "按这个供应商提供的接口决定能开哪些")
	if claude := mustFind(t, tt, "给 Claude Code 用"); claude.Y < heading.Y {
		t.Fatal("the switches are under the block's heading")
	}
	native := mustFind(t, tt, "目前只支持 Anthropic 官方 API")
	if direct := mustFind(t, tt, "Heya 直连"); native.Y < direct.Y || native.Y > direct.Y+30 {
		t.Fatal("the direct row says why it is grey", native, direct)
	}
	reason := mustFind(t, tt, "至少留一个 Agent；不想用了可以停用或删除这个供应商")
	if claude := mustFind(t, tt, "Claude Code"); reason.Y < claude.Y || reason.Y > claude.Y+30 {
		t.Fatal("the last one on says why it cannot go off", reason, claude)
	}
	mustClick(t, tt, "给 Claude Code 用")
	tt.Frame()
	mustClick(t, tt, "给 Heya 直连 用")
	tt.Frame()
	if _, agents, _, _ := fake.asked(); len(agents) != 0 {
		t.Fatal("a grey switch sends nothing", agents)
	}
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	if _, agents, _, _ := fake.asked(); strings.Join(agents, "|") != "deepseek claude,codex" {
		t.Fatal(agents)
	}
	if got := h.a.aiDetailAgents(deepseek()); strings.Join(got, ",") != "claude,codex" {
		t.Fatal("both are on once heya has them", got)
	}
	if tt.HasText("至少留一个 Agent；不想用了可以停用或删除这个供应商") {
		t.Fatal("two on: neither is the last")
	}

	// Codex's account in use: its switch is grey and says so.
	p := api.providersData()
	p.mu.Lock()
	p.list.Providers[0].Bound[1].InUse = true
	p.mu.Unlock()
	h.a.state.RefreshProviders(context.Background())
	tt.Frame()
	inUse, busy := mustFind(t, tt, "正在用"), mustFind(t, tt, "正被座位或主会话用着，先换掉再关")
	if codex := mustFind(t, tt, "Codex"); inUse.Y < codex.Y || inUse.Y > codex.Y+30 || busy.Y > inUse.Y+4 || busy.Y < inUse.Y-4 {
		t.Fatal("Codex's line says it is in use and why it cannot go off", inUse, busy, codex)
	}
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	if _, agents, _, _ := fake.asked(); len(agents) != 1 {
		t.Fatal("in use: nothing sent", agents)
	}

	// heya refuses all the same (it came into use since the list was read).
	p.mu.Lock()
	p.list.Providers[0].Bound[1].InUse = false
	p.mu.Unlock()
	h.a.state.RefreshProviders(context.Background())
	tt.Frame()
	fake.mu.Lock()
	fake.refuseAg = &heyaapi.AccountError{Code: "in-use", Message: "deepseek-codex 正被座位或主会话用着，先换掉再删"}
	fake.mu.Unlock()
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	if _, agents, _, _ := fake.asked(); len(agents) != 2 || agents[1] != "deepseek claude" {
		t.Fatal(agents)
	}
	mustFind(t, tt, "deepseek-codex 正被座位或主会话用着，先换掉再删")
	if got := h.a.aiDetailAgents(deepseek()); strings.Join(got, ",") != "claude,codex" {
		t.Fatal("refused, the switches are as before", got)
	}
	// The vendor's 403 says heya's words too, not a general line.
	fake.mu.Lock()
	fake.refuseAg = &heyaapi.AccountError{Code: "forbidden", Message: "没有权限（403）"}
	fake.mu.Unlock()
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	mustLabel(t, tt, "没有权限（403）")

	// Kimi has no interface Codex needs: grey, and its row says so.
	mustClick(t, tt, "回到供应商列表")
	tt.Frame()
	mustClick(t, tt, "详情 Kimi")
	tt.Frame()
	lacks := mustFind(t, tt, "这个供应商没有 Codex 要的接口")
	if codex := mustFind(t, tt, "Codex"); lacks.Y < codex.Y || lacks.Y > codex.Y+30 {
		t.Fatal("Codex's row says why", lacks, codex)
	}
	asked := len(fake.agents)
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	if _, agents, _, _ := fake.asked(); len(agents) != asked {
		t.Fatal("no interface: nothing sent", agents)
	}
}

// The addresses API provider gives a provider are shown read-only;
// with none, a line says so.
func TestAIProviderDetailEndpoints(t *testing.T) {
	api := providersFixture(t)
	p := api.providersData()
	p.list.Providers[0].Endpoints = heyaapi.AIProviderEndpoints{Chat: "https://api.deepseek.com/v1", Anthropic: "https://api.deepseek.com/anthropic"}
	_, tt := openDeepSeek(t, api)
	heading := mustFind(t, tt, "地址")
	for _, text := range []string{"Chat Completions", "https://api.deepseek.com/v1", "Anthropic Messages", "https://api.deepseek.com/anthropic"} {
		if r := mustFind(t, tt, text); r.Y < heading.Y {
			t.Fatalf("%s is under 地址", text)
		}
	}
	if tt.HasText("Responses") {
		t.Fatal("an address API provider did not give is not listed")
	}
	mustClick(t, tt, "回到供应商列表")
	tt.Frame()
	mustClick(t, tt, "详情 Kimi")
	tt.Frame()
	mustLabel(t, tt, "没有接口地址。")
}

// 出错时 is no standing card: only a failed key change puts a
// row in the 密钥 block (between its heading and 模型), and the vendor's 403
// says heya's words there; without a failure there is none.
func TestAIProviderDetailKeyErrorOnlyInKeyBlock(t *testing.T) {
	api := providersFixture(t)
	_, tt := openDeepSeek(t, api)
	for _, text := range []string{"出错时", "旧密钥没变，给 Agent 的绑定也都保留。", "没有权限（403）"} {
		if tt.HasText(text) {
			t.Fatalf("no failure, no %q: %q", text, tt.Texts())
		}
	}
	key := newKey(t)
	api.providerDetail().refuseKey = &heyaapi.AccountError{Code: "forbidden", Message: "没有权限（403）"}
	mustClick(t, tt, "换密钥")
	tt.Frame()
	mustClick(t, tt, "新的 API 密钥")
	tt.Type(key)
	tt.Frame()
	mustClick(t, tt, "验一下并换")
	tt.Frame()
	keyHead, models := mustFind(t, tt, "密钥"), mustFind(t, tt, "模型")
	for _, text := range []string{"没有权限（403）", "旧密钥没变，给 Agent 的绑定也都保留。"} {
		if r := mustFind(t, tt, text); r.Y < keyHead.Y || r.Y > models.Y {
			t.Fatalf("%q is in the 密钥 block: %v %v %v", text, keyHead, r, models)
		}
	}
	noKeyAnywhere(t, tt, key)
}

// 删除这个供应商 is the ⋯ menu's last; it asks, saying it goes from Heya and
// API provider. In use, the page stays and says why; deleted, back to the list.
func TestAIProviderDetailDeletes(t *testing.T) {
	api := providersFixture(t)
	h, tt := openDeepSeek(t, api)
	fake := api.providerDetail()
	var asked []string
	h.a.ask = func(title, message, detail, yes string) bool {
		if h.a.aiDetail.deleting {
			t.Error("delete progress visible before confirmation")
		}
		asked = append(asked, message+"|"+detail+"|"+yes)
		return len(asked) > 1
	}
	mustClick(t, tt, "DeepSeek 的更多操作")
	tt.Frame()
	// The menu's items are drawn after the page: the last of each name is the menu's.
	texts := tt.Texts()
	last := func(text string) int {
		for i := len(texts) - 1; i >= 0; i-- {
			if texts[i] == text {
				return i
			}
		}
		return -1
	}
	if del := last("删除这个供应商"); del < 0 || last("换密钥") > del || last("拉一次模型清单") > del {
		t.Fatalf("删除 is the menu's last: %q", texts)
	}
	mustClick(t, tt, "删除 DeepSeek")
	tt.Frame()
	if len(asked) != 1 || !strings.Contains(asked[0], "删除 DeepSeek？") || !strings.Contains(asked[0], "Heya 删掉供应商和钥匙串里的密钥") {
		t.Fatal(asked)
	}
	if _, _, deletes, _ := fake.asked(); len(deletes) != 0 || h.a.aiDetail.id != "deepseek" {
		t.Fatal("cancelled: nothing deleted, the page stays")
	}

	fake.mu.Lock()
	fake.refuseDel = &heyaapi.AccountError{Code: "in-use", Message: "ds-claude 正被座位或主会话用着，先换掉再删"}
	fake.mu.Unlock()
	mustClick(t, tt, "DeepSeek 的更多操作")
	tt.Frame()
	mustClick(t, tt, "删除 DeepSeek")
	tt.Frame()
	if _, _, deletes, _ := fake.asked(); strings.Join(deletes, ",") != "deepseek" || h.a.aiDetail.id != "deepseek" {
		t.Fatal("in use: the page stays", deletes)
	}
	mustFind(t, tt, "ds-claude 正被座位或主会话用着，先换掉再删")

	fake.mu.Lock()
	fake.refuseDel = nil
	fake.mu.Unlock()
	mustClick(t, tt, "DeepSeek 的更多操作")
	tt.Frame()
	mustClick(t, tt, "删除 DeepSeek")
	tt.Frame()
	if _, _, deletes, _ := fake.asked(); len(deletes) != 2 || h.a.aiDetail.id != "" {
		t.Fatal("deleted: back to the list", deletes)
	}
	tt.Frame()
	if tt.HasText("DeepSeek") || !tt.HasText("Kimi") {
		t.Fatalf("the list is read again without DeepSeek: %q", tt.Texts())
	}
}

// HEYA_SHOT=<dir>: DeepSeek's details in Settings, light and dark, with 换密钥
// open and heya's answer to a bad key (the red row), Codex in use and the
// direct row grey, its addresses; and the ⋯ menu open in light.
func TestAIProviderDetailShots(t *testing.T) {
	for _, shot := range []struct {
		name       string
		dark, menu bool
	}{
		{"light", false, false},
		{"dark", true, false},
		{"menu-light", false, true},
	} {
		api := providersFixture(t)
		p := api.providersData()
		p.list.Providers[0].Bound = append(p.list.Providers[0].Bound, heyaapi.AIProviderBinding{Agent: "codex", Account: "ds-codex", InUse: true})
		p.list.Providers[0].Endpoints = heyaapi.AIProviderEndpoints{Chat: "https://api.deepseek.com/v1", Anthropic: "https://api.deepseek.com/anthropic"}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		ctx := context.Background()
		h.a.state.RefreshTeam(ctx)
		h.a.state.RefreshAgents(ctx)
		h.a.state.RefreshAccounts(ctx)
		h.a.state.RefreshProviders(ctx)
		h.a.settingsTab = tabAIs
		h.a.aiManaging = true
		tt := ui.NewTester(h.a.settingsView, 1280, 900)
		tt.SetDark(shot.dark)
		tt.Frame()
		mustClick(t, tt, "详情 DeepSeek")
		tt.Frame()
		key := newKey(t)
		mustClick(t, tt, "拉一次模型清单")
		tt.Frame()
		if shot.menu {
			mustClick(t, tt, "DeepSeek 的更多操作")
		} else {
			api.providerDetail().refuseKey = &heyaapi.AccountError{Code: "bad-key", Message: "密钥不对：拉取模型清单被拒绝（401）"}
			mustClick(t, tt, "换密钥")
			tt.Frame()
			mustClick(t, tt, "新的 API 密钥")
			tt.Type(key)
			tt.Frame()
			mustClick(t, tt, "验一下并换")
		}
		tt.Frame()
		noKeyAnywhere(t, tt, key)
		noFakeKey(t, tt)
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-provider-detail-"+shot.name+".png"))
		}
	}
}
