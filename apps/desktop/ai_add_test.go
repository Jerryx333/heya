package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// The fake heya's side of 添加供应商: its presets, the adds it was asked for
// and the answer to give, and the provider responses.
type fakeProviderAdd struct {
	afterAdd func()
	mu       sync.Mutex
	groups   []heyaapi.AIPresetGroup
	adds     []heyaapi.NewAIProvider
	refuse   *heyaapi.AccountError
	gate     chan struct{} // when set, an add waits for it
}

var providerAddOf sync.Map // *testAPI -> *fakeProviderAdd

func agentList(agents ...string) *[]string { return &agents }

func (f *testAPI) providerAdd() *fakeProviderAdd {
	v, _ := providerAddOf.LoadOrStore(f, &fakeProviderAdd{groups: []heyaapi.AIPresetGroup{
		{ID: "vendors", Label: "vendors", Items: []heyaapi.AIPresetItem{
			{ID: "anthropic", Name: "Anthropic", Agents: agentList("claude")},
			{ID: "openai", Name: "OpenAI", Agents: agentList("codex")},
			{ID: "xai", Name: "xAI", Agents: agentList("claude", "codex")},
			{ID: "kimi-code", Name: "Kimi Code", Agents: agentList("claude")},
			{ID: "odd", Name: "Odd Vendor", Agents: nil},
			{ID: "v6", Name: "Vendor Six", Agents: agentList("claude")},
			{ID: "v7", Name: "Vendor Seven", Agents: agentList("claude")},
			{ID: "v8", Name: "Vendor Eight", Agents: agentList("codex")},
			{ID: "v9", Name: "Vendor Nine", Agents: agentList("claude")},
			{ID: "v10", Name: "Vendor Ten", Agents: agentList("claude")},
			{ID: "v11", Name: "Vendor Eleven", Agents: agentList("claude", "codex")},
		}},
		{ID: "relays", Label: "relays", Items: []heyaapi.AIPresetItem{
			{ID: "openrouter", Name: "OpenRouter", Agents: agentList("claude")},
			{ID: "vercel", Name: "Vercel AI Gateway", Agents: agentList("claude", "codex")},
		}},
		{ID: "local", Label: "local", Items: []heyaapi.AIPresetItem{{ID: "ollama", Name: "Ollama", Agents: agentList("claude")}}},
	}})
	return v.(*fakeProviderAdd)
}

func (f *testAPI) AIPresets(context.Context) ([]heyaapi.AIPresetGroup, error) {
	d := f.providerAdd()
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.groups, nil
}

func (f *testAPI) AddAIProvider(_ context.Context, provider heyaapi.NewAIProvider) (heyaapi.AddedAIProvider, error) {
	d := f.providerAdd()
	d.mu.Lock()
	d.adds = append(d.adds, provider)
	gate, refuse := d.gate, d.refuse
	d.mu.Unlock()
	if gate != nil {
		<-gate
	}
	if refuse != nil {
		return heyaapi.AddedAIProvider{}, refuse
	}
	id, name := provider.Preset, provider.Preset
	if provider.Custom != nil {
		id, name = "custom-1", provider.Custom.Name
	}
	for _, group := range d.groups {
		for _, item := range group.Items {
			if item.ID == id {
				name = item.Name
			}
		}
	}
	p := f.providersData()
	p.mu.Lock()
	p.list.Providers = append(p.list.Providers, heyaapi.AIProvider{ID: id, Name: name, Preset: provider.Preset, KeyMasked: "sk-••••abcd", AgentsAvailable: provider.Agents})
	p.mu.Unlock()
	if d.afterAdd != nil {
		d.afterAdd()
	}
	return heyaapi.AddedAIProvider{ID: id, Accounts: []string{id + "-claude"}}, nil
}

func (d *fakeProviderAdd) added() []heyaapi.NewAIProvider {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]heyaapi.NewAIProvider(nil), d.adds...)
}

// newKey is a key made up for this test alone: no fixture can hold it.
func newKey(t *testing.T) string {
	t.Helper()
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return "sk-test-" + hex.EncodeToString(b)
}

// aiAddSettings draws Settings on AI → 供应商, the dialogs over it.
func aiAddSettings(t *testing.T, api *testAPI) (*testApp, *ui.Tester) {
	t.Helper()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	ctx := context.Background()
	h.a.state.RefreshTeam(ctx)
	h.a.state.RefreshAgents(ctx)
	h.a.state.RefreshAccounts(ctx)
	h.a.state.RefreshProviders(ctx)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt := ui.NewTester(h.a.settingsView, 1280, 800)
	tt.Frame()
	return h, tt
}

// typeUnder types into the field under the heading text (the field and its
// heading share a name, and the heading comes first).
func typeUnder(t *testing.T, tt *ui.Tester, heading, text string) {
	t.Helper()
	r := mustFind(t, tt, heading)
	tt.ClickAt(r.X+20, r.Y+r.H+6+14)
	tt.Type(text)
	tt.Frame()
}

func pickPreset(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	mustClick(t, tt, name)
	tt.Frame()
	if !tt.HasText("API 密钥") {
		t.Fatalf("picking %s should open the form: %q", name, tt.Texts())
	}
}

func noKeyAnywhere(t *testing.T, tt *ui.Tester, key string, logs ...string) {
	t.Helper()
	for _, text := range tt.Texts() {
		if strings.Contains(text, key) {
			t.Fatalf("the key is on screen: %q", text)
		}
	}
	for _, log := range logs {
		if strings.Contains(log, key) {
			t.Fatal("the key is in the log")
		}
	}
}

// Both 添加供应商 open the dialog; the search filters the grid; a preset's
// form offers only the Agents it serves, and both when heya does not know.
func TestAIAddOpensSearchesAndPicks(t *testing.T) {
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	for _, text := range []string{"添加供应商", "厂商", "中转", "本地模型", "Anthropic", "OpenRouter", "Ollama", "不花钱 · 要先在这台电脑上运行", "还有 2 家", "添加后确认", "Claude Code、Codex"} {
		mustFind(t, tt, text)
	}
	if tt.HasText("Vendor Eleven") || tt.HasText("先装 magpie") || tt.HasText("先装连接工具") {
		t.Fatal("a long group shows its first nine; provider setup is available", tt.Texts())
	}
	vendors, relays := mustFind(t, tt, "厂商"), mustFind(t, tt, "中转")
	if relays.Y <= vendors.Y {
		t.Fatal("relays are their own group, under the vendors")
	}
	mustClick(t, tt, "还有 2 家")
	tt.Frame()
	mustFind(t, tt, "Vendor Eleven")

	mustClick(t, tt, "查找供应商")
	tt.Type("open")
	tt.Frame()
	if !tt.HasText("OpenAI") || !tt.HasText("OpenRouter") || tt.HasText("xAI") || tt.HasText("Ollama") {
		t.Fatalf("the search keeps only what matches: %q", tt.Texts())
	}
	tt.Type("zzz")
	tt.Frame()
	mustFind(t, tt, "没有找到「openzzz」。可以用自定义地址添加。")
	h.a.aiAdd.search = ""
	tt.Frame()

	pickPreset(t, tt, "OpenRouter")
	mustFind(t, tt, "给 Claude Code 用")
	if _, ok := tt.Find("给 Codex 用"); ok {
		t.Fatal("OpenRouter serves Claude Code only")
	}
	mustClick(t, tt, "选别家")
	tt.Frame()
	pickPreset(t, tt, "Odd Vendor")
	mustFind(t, tt, "给 Claude Code 用")
	mustFind(t, tt, "给 Codex 用")
	if !h.a.aiAdd.claude || !h.a.aiAdd.codex {
		t.Fatal("both start ticked when heya does not know")
	}
	mustClick(t, tt, "关闭")
	tt.Frame()
	if h.a.aiAdd.open || tt.HasText("试一下并添加") {
		t.Fatal("× closes the dialog")
	}

	// The empty card's button opens it too.
	_, empty := aiAddSettings(t, emptyProvidersFixture())
	mustClick(t, empty, "＋ 添加供应商")
	empty.Frame()
	mustFind(t, empty, "查找供应商")
}

// Added: heya gets the preset, the key and the Agents; while it tests, the
// button says so; then the dialog closes and the list is read again, with
// the new one marked.
func TestAIAddSucceeds(t *testing.T) {
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	key := newKey(t)
	add := api.providerAdd()
	gate := make(chan struct{})
	add.gate = gate
	h.a.dispatch = func(fn func()) { go fn() }
	mustClick(t, tt, "＋ 添加供应商")
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("xAI") })
	pickPreset(t, tt, "xAI")
	typeUnder(t, tt, "API 密钥", key)
	if h.a.aiAdd.key != key {
		t.Fatal("the key field did not take the key")
	}
	p := api.providersData()
	p.mu.Lock()
	reads := p.reads
	p.mu.Unlock()
	mustClick(t, tt, "试一下并添加")
	waitFor(t, func() bool { return len(add.added()) == 1 })
	tt.Frame()
	mustFind(t, tt, "正在测试…")
	if h.a.aiAdd.key != "" {
		t.Fatal("the key stays in the field after it went to heya")
	}
	noKeyAnywhere(t, tt, key)
	close(gate)
	waitFor(t, func() bool { tt.Frame(); return !h.a.aiAdd.open })
	sent := add.added()[0]
	if sent.Preset != "xai" || sent.Key != key || strings.Join(sent.Agents, ",") != "claude,codex" || sent.Custom != nil {
		t.Fatalf("heya got %v", sent)
	}
	waitFor(t, func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		return p.reads > reads
	})
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("xAI") && !tt.HasText("试一下并添加") })
	if h.a.aiAdd.chosen != "xai" {
		t.Fatal("the new one is marked in the list")
	}
	noKeyAnywhere(t, tt, key)
}

// bad-key: the dialog stays, saying heya's words; the key is on no screen
// and in no log. exists: 用已有的 closes it and marks the one there.
func TestAIAddFailures(t *testing.T) {
	var logs bytes.Buffer
	var logMu sync.Mutex
	logger := slog.New(slog.NewTextHandler(lockedWriter{&logs, &logMu}, nil))
	old := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(old) })
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	h.a.log = logger
	key := newKey(t)
	add := api.providerAdd()
	add.refuse = &heyaapi.AccountError{Code: "bad-key", Message: "密钥不对：拉取模型清单被拒绝（401）"}
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	pickPreset(t, tt, "Anthropic")
	typeUnder(t, tt, "API 密钥", key)
	mustClick(t, tt, "试一下并添加")
	tt.Frame()
	if !h.a.aiAdd.open {
		t.Fatal("a failure leaves the dialog open")
	}
	mustFind(t, tt, "密钥不对") // an errorRow: its title, then the words
	message, button := mustFind(t, tt, "拉取模型清单被拒绝（401）"), mustFind(t, tt, "试一下并添加")
	if message.Y > button.Y {
		t.Fatal("heya's words are above the buttons, under the form")
	}
	if tt.HasText("用已有的") {
		t.Fatal("用已有的 is for exists only")
	}
	logMu.Lock()
	text := logs.String()
	logMu.Unlock()
	noKeyAnywhere(t, tt, key, text)

	add.mu.Lock()
	add.refuse = &heyaapi.AccountError{Code: "exists", Message: "已经有 DeepSeek，可以直接用它，或者给它换密钥", Existing: "deepseek"}
	add.mu.Unlock()
	typeUnder(t, tt, "API 密钥", key)
	mustClick(t, tt, "试一下并添加")
	tt.Frame()
	mustFind(t, tt, "已经有 DeepSeek，可以直接用它，或者给它换密钥")
	mustClick(t, tt, "用已有的")
	tt.Frame()
	if h.a.aiAdd.open || h.a.aiAdd.chosen != "deepseek" || len(add.added()) != 2 {
		t.Fatal("用已有的 closes the dialog and marks DeepSeek, adding nothing", h.a.aiAdd.open, h.a.aiAdd.chosen)
	}
	noKeyAnywhere(t, tt, key)
}

type lockedWriter struct {
	b  *bytes.Buffer
	mu *sync.Mutex
}

func (w lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

// A custom one: no address, nothing to send; the Anthropic address alone
// lets Claude Code be ticked and not Codex.
func TestAIAddCustom(t *testing.T) {
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	key := newKey(t)
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	mustClick(t, tt, "自定义地址")
	tt.Frame()
	for _, text := range []string{"名字", "Anthropic 接口地址", "Responses 接口地址", "Chat 接口地址", "给 Claude Code 用", "给 Codex 用"} {
		mustFind(t, tt, text)
	}
	typeUnder(t, tt, "名字", "My Relay")
	typeUnder(t, tt, "API 密钥", key)
	add := api.providerAdd()
	mustClick(t, tt, "试一下并添加")
	tt.Frame()
	if len(add.added()) != 0 || h.a.aiAdd.claude || h.a.aiAdd.codex {
		t.Fatal("without an address there is nothing to send and no Agent to tick")
	}
	typeUnder(t, tt, "Anthropic 接口地址", "https://relay.example.com/anthropic")
	tt.Frame()
	if !h.a.aiAdd.claude || h.a.aiAdd.codex {
		t.Fatal("the Anthropic address lets Claude Code be ticked, and starts it ticked")
	}
	mustClick(t, tt, "给 Codex 用")
	tt.Frame()
	if h.a.aiAdd.codex {
		t.Fatal("Codex needs the Responses address")
	}
	mustClick(t, tt, "试一下并添加")
	tt.Frame()
	sent := add.added()
	if len(sent) != 1 || sent[0].Preset != "" || sent[0].Custom == nil || sent[0].Custom.Name != "My Relay" ||
		sent[0].Custom.Anthropic != "https://relay.example.com/anthropic" || sent[0].Custom.Responses != "" || sent[0].Custom.Chat != "" ||
		sent[0].Key != key || strings.Join(sent[0].Agents, ",") != "claude" {
		t.Fatalf("heya got %v", sent)
	}
	noKeyAnywhere(t, tt, key)
}

// HEYA_SHOT=<dir>: the dialog, light and dark, on its first step and on the
// form with heya's answer to a bad key.
func TestAIAddShots(t *testing.T) {
	for _, shot := range []struct {
		name string
		form bool
		dark bool
	}{
		{"pick-light", false, false},
		{"pick-dark", false, true},
		{"form-light", true, false},
		{"form-dark", true, true},
	} {
		api := providersFixture(t)
		h, tt := aiAddSettings(t, api)
		tt.SetDark(shot.dark)
		key := newKey(t)
		mustClick(t, tt, "＋ 添加供应商")
		tt.Frame()
		if shot.form {
			api.providerAdd().refuse = &heyaapi.AccountError{Code: "bad-key", Message: "密钥不对：拉取模型清单被拒绝（401）"}
			pickPreset(t, tt, "xAI")
			typeUnder(t, tt, "API 密钥", key)
			mustClick(t, tt, "试一下并添加")
			typeUnder(t, tt, "API 密钥", key)
		}
		tt.Frame()
		noKeyAnywhere(t, tt, key)
		if h.a.aiAdd.key != "" && !shot.form {
			t.Fatal("no key on the first step")
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-add-"+shot.name+".png"))
		}
	}
}
