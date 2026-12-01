package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

//  ( 第 4 屏): the dialog says how each way pays — 用订阅登录 first (Claude Code, Codex, Gemini CLI greyed
// with why), then 用 API 密钥 over the vendors and relays, 本地模型 last. Codex opens the ChatGPT sign-in on the Agent
// segment; Gemini CLI does nothing.
func TestAIAddSubscriptionGroup(t *testing.T) {
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	for _, text := range []string{"用订阅登录", "不另外花钱 · 用你已有的订阅，由官方工具自己登录", "Claude Code", "Codex", "ChatGPT 订阅",
		"Gemini CLI", "Heya 还接不了", "用 API 密钥", "按量付费 · 用多少付多少，填一把密钥就能用", "不花钱 · 要先在这台电脑上运行"} {
		mustFind(t, tt, text)
	}
	subs, keys, vendors, relays, local := mustFind(t, tt, "用订阅登录"), mustFind(t, tt, "用 API 密钥"), mustFind(t, tt, "厂商"), mustFind(t, tt, "中转"), mustFind(t, tt, "本地模型")
	if !(subs.Y < keys.Y && keys.Y < vendors.Y && vendors.Y < relays.Y && relays.Y < local.Y) {
		t.Fatalf("order: 订阅 %v, API key %v, 厂商 %v, 中转 %v, 本地 %v", subs.Y, keys.Y, vendors.Y, relays.Y, local.Y)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "ai-add-subscriptions.png"))
	}
	// Gemini CLI: greyed, nothing happens.
	mustClick(t, tt, "Gemini CLI")
	tt.Frame()
	if !h.a.aiAdd.open {
		t.Fatal("Gemini CLI is greyed: the dialog stays")
	}
	// The search filters it too.
	mustClick(t, tt, "查找供应商")
	tt.Type("chatgpt")
	tt.Frame()
	if !tt.HasText("Codex") || tt.HasText("Gemini CLI") {
		t.Fatalf("search: %q", tt.Texts())
	}
	h.a.aiAdd.search = ""
	tt.Frame()
	// Codex: the ChatGPT sign-in on the Agent segment.
	mustClick(t, tt, "Codex")
	tt.Frame()
	if h.a.aiAdd.open || h.a.agentsSeg != agentSegAgents || !h.a.accountForm.chatgpt {
		t.Fatalf("Codex should open the ChatGPT sign-in: open=%v seg=%q chatgpt=%v", h.a.aiAdd.open, h.a.agentsSeg, h.a.accountForm.chatgpt)
	}
}

// Claude Code by this Mac's own sign-in: Heya runs no Claude login, so the account is added only onto
// a sign-in that is there, by the Agent page's 加入; otherwise the tile says how and writes nothing. One there and
// signed in: greyed 已加; one there whose sign-in is gone: 重新登录, which says how.
func TestAIAddSubscriptionClaude(t *testing.T) {
	yes, no := true, false
	open := func(t *testing.T, signedIn *bool, taken bool) (*testApp, *ui.Tester, *testAPI, *meteredAsker) {
		api := providersFixture(t)
		a := api.accounts()
		a.list.ClaudeTaken = taken
		a.list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.300", MinVersion: "2.1.295", SignedIn: signedIn, Added: taken}}
		h, tt := aiAddSettings(t, api)
		asker := &meteredAsker{answer: true}
		h.a.confirm = asker.confirm
		mustClick(t, tt, "＋ 添加供应商")
		h.waitUntil(t, "读到账号", func(appstate.Snapshot) bool { tt.Frame(); return !tt.HasText("正在看这台电脑的登录…") })
		return h, tt, api, asker
	}
	added := func(api *testAPI) []heyaapi.NewAccount {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return slices.Clone(a.added)
	}
	t.Run("signed out: says how, writes nothing", func(t *testing.T) {
		h, tt, api, asker := open(t, &no, false)
		mustClick(t, tt, "Claude Code")
		h.waitUntil(t, "给出登录指引", func(appstate.Snapshot) bool { return asker.count() == 1 })
		time.Sleep(50 * time.Millisecond)
		if got := added(api); len(got) != 0 {
			t.Fatalf("not signed in, nothing is added: %v", got)
		}
		asker.mu.Lock()
		said := asker.asked[0]
		asker.mu.Unlock()
		if !strings.Contains(said, "claude auth login") {
			t.Fatalf("how to sign in: %q", said)
		}
	})
	t.Run("signed in: asked, then added as the Agent page adds it", func(t *testing.T) {
		h, tt, api, _ := open(t, &yes, false)
		mustFind(t, tt, "已登录 · 加入")
		mustClick(t, tt, "Claude Code")
		h.waitUntil(t, "加入", func(appstate.Snapshot) bool { return len(added(api)) == 1 })
		if got := added(api)[0]; got.Kind != "claude" || !got.Local {
			t.Fatalf("added %+v", got)
		}
		if h.a.aiAdd.open {
			t.Fatal("the dialog closes onto the Agent segment")
		}
	})
	t.Run("added and signed in: greyed", func(t *testing.T) {
		h, tt, api, asker := open(t, &yes, true)
		mustFind(t, tt, "已加 · 只接一个 Claude 号")
		mustClick(t, tt, "Claude Code")
		tt.Frame()
		if !h.a.aiAdd.open || asker.count() != 0 || len(added(api)) != 0 {
			t.Fatal("a second Claude sign-in is not offered")
		}
	})
	t.Run("added, sign-in gone: 重新登录 says how", func(t *testing.T) {
		h, tt, api, asker := open(t, &no, true)
		mustFind(t, tt, "登录有问题 · 重新登录")
		mustClick(t, tt, "Claude Code")
		h.waitUntil(t, "重新登录指引", func(appstate.Snapshot) bool { return asker.count() == 1 })
		if len(added(api)) != 0 {
			t.Fatal("nothing is added")
		}
	})
}

// Codex with a tool's details open on the Agent segment: the jump closes them, so the add panel and
// its ChatGPT sign-in show.
func TestAIAddCodexClosesToolDetails(t *testing.T) {
	api := providersFixture(t)
	h, tt := aiAddSettings(t, api)
	h.a.agentsTool = "codex"
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	mustClick(t, tt, "Codex")
	tt.Frame()
	if h.a.agentsTool != "" || h.a.agentsSeg != agentSegAgents || !h.a.agentsAdding || !h.a.accountForm.chatgpt {
		t.Fatalf("tool=%q seg=%q adding=%v chatgpt=%v", h.a.agentsTool, h.a.agentsSeg, h.a.agentsAdding, h.a.accountForm.chatgpt)
	}
	tt.Frame()
	mustFind(t, tt, locales.AccountsSignIn())
}

// Review: a read of this Mac's sign-ins that fails is said, with 重试 — at first (the tile reads again), and
// over an older list (used, said to be maybe out of date).
func TestAIAddSubscriptionAccountsReadFails(t *testing.T) {
	yes := true
	setErr := func(api *testAPI, err error) {
		a := api.accounts()
		a.mu.Lock()
		a.readErr = err
		a.mu.Unlock()
	}
	t.Run("first read fails", func(t *testing.T) {
		api := providersFixture(t)
		api.accounts().list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.300", SignedIn: &yes}}
		setErr(api, errors.New("timeout"))
		h, tt := aiAddSettings(t, api)
		mustClick(t, tt, "＋ 添加供应商")
		h.waitUntil(t, "说没查到", func(appstate.Snapshot) bool {
			tt.Frame()
			return tt.HasText("没查到这台电脑的登录 · 重试")
		})
		setErr(api, nil)
		mustClick(t, tt, "Claude Code")
		h.waitUntil(t, "重读后可加入", func(appstate.Snapshot) bool { tt.Frame(); return tt.HasText("已登录 · 加入") })
	})
	t.Run("a later read fails", func(t *testing.T) {
		api := providersFixture(t)
		api.accounts().list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.300", SignedIn: &yes}}
		h, tt := aiAddSettings(t, api)
		h.a.state.RefreshAccounts(context.Background())
		setErr(api, errors.New("timeout"))
		mustClick(t, tt, "＋ 添加供应商")
		h.waitUntil(t, "说可能不是最新", func(appstate.Snapshot) bool {
			tt.Frame()
			return tt.HasText("没查到最新的登录，下面可能不是最新")
		})
		mustFind(t, tt, "已登录 · 加入") // the older list, still used
		setErr(api, nil)
		mustClick(t, tt, "重试")
		h.waitUntil(t, "重试后不再提", func(appstate.Snapshot) bool {
			tt.Frame()
			return !tt.HasText("没查到最新的登录，下面可能不是最新")
		})
	})
}

// Review: 重试 reads once at a time — while a read is under way it says 正在重试… and a click starts nothing.
// (Tests run a.run inline, so the held read is started from a goroutine here, as a 重试 would be.)
func TestAIAddSubscriptionRetryOnce(t *testing.T) {
	yes := true
	api := providersFixture(t)
	acc := api.accounts()
	acc.list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.300", SignedIn: &yes}}
	h, tt := aiAddSettings(t, api)
	h.a.state.RefreshAccounts(context.Background())
	acc.mu.Lock()
	acc.readErr = errors.New("timeout")
	acc.mu.Unlock()
	mustClick(t, tt, "＋ 添加供应商")
	h.waitUntil(t, "说可能不是最新", func(appstate.Snapshot) bool {
		tt.Frame()
		return tt.HasText("没查到最新的登录，下面可能不是最新")
	})
	gate := make(chan struct{})
	acc.mu.Lock()
	acc.readErr, acc.gate = nil, gate
	before := acc.reads
	acc.mu.Unlock()
	done := make(chan struct{})
	go func() { h.a.state.RetryAccounts(context.Background()); close(done) }()
	h.waitUntil(t, "正在重试", func(s appstate.Snapshot) bool { tt.Frame(); return tt.HasText("正在重试…") })
	mustClick(t, tt, "正在重试…")
	tt.Frame()
	acc.mu.Lock()
	during := acc.reads - before
	acc.mu.Unlock()
	if during != 1 {
		t.Fatalf("one read while retrying, got %d", during)
	}
	close(gate)
	<-done
	h.waitUntil(t, "重试完", func(appstate.Snapshot) bool {
		tt.Frame()
		return !tt.HasText("没查到最新的登录，下面可能不是最新")
	})
}
