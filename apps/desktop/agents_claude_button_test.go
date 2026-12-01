package main

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//: the Agent segment's Claude 订阅 button says and does what the 添加供应商 dialog's Claude tile does (one
// judgement, aiClaudeSubscription): it never writes a bare Claude config any more.
func TestAgentsClaudeButtonFollowsSignIn(t *testing.T) {
	yes, no := true, false
	open := func(t *testing.T, signedIn *bool, found, taken bool) (*testApp, *testAPI, *meteredAsker, func(string)) {
		api := agentsFixture()
		acc := api.accounts()
		acc.list.ClaudeTaken = taken
		acc.list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: found, Version: "2.1.300", MinVersion: "2.1.295", SignedIn: signedIn, Added: taken}}
		h, tt := readyAgents(t, api)
		asker := &meteredAsker{answer: true}
		h.a.confirm = asker.confirm
		mustClick(t, tt, "＋ 添加账号")
		tt.Frame()
		see := func(want string) {
			t.Helper()
			h.waitUntil(t, want, func(appstate.Snapshot) bool { tt.Frame(); return tt.HasText(want) })
		}
		return h, api, asker, func(label string) {
			see("Claude 订阅：")
			if label != "" {
				see(label)
			}
			mustClick(t, tt, "Claude 订阅")
			tt.Frame()
		}
	}
	added := func(api *testAPI) []heyaapi.NewAccount {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return slices.Clone(a.added)
	}
	said := func(asker *meteredAsker) string {
		asker.mu.Lock()
		defer asker.mu.Unlock()
		return strings.Join(asker.asked, "\n")
	}
	t.Run("signed in: asked, then the sign-in there is added", func(t *testing.T) {
		h, api, asker, click := open(t, &yes, true, false)
		click("Claude 订阅：已登录 · 加入")
		h.waitUntil(t, "加入", func(appstate.Snapshot) bool { return len(added(api)) == 1 })
		if got := added(api)[0]; got.Kind != "claude" || !got.Local {
			t.Fatalf("added %+v, not the local sign-in", got)
		}
		if !strings.Contains(said(asker), "以 Claude Code 自己报的为准") {
			t.Fatalf("asked %q", said(asker))
		}
	})
	for _, c := range []struct {
		name     string
		signedIn *bool
		found    bool
		line     string
	}{
		{"signed out", &no, true, "Claude 订阅：没登录"},
		{"not found", nil, false, "Claude 订阅：没找到 Claude Code"},
	} {
		t.Run(c.name+": says how to sign in, writes nothing", func(t *testing.T) {
			h, api, asker, click := open(t, c.signedIn, c.found, false)
			click(c.line)
			h.waitUntil(t, "登录指引", func(appstate.Snapshot) bool { return asker.count() == 1 })
			time.Sleep(50 * time.Millisecond)
			if len(added(api)) != 0 || !strings.Contains(said(asker), "claude auth login") {
				t.Fatalf("added %v, asked %q", added(api), said(asker))
			}
		})
	}
	t.Run("added, sign-in gone: 重新登录 says how", func(t *testing.T) {
		h, api, asker, click := open(t, &no, true, true)
		click("Claude 订阅：登录有问题 · 重新登录")
		h.waitUntil(t, "重新登录指引", func(appstate.Snapshot) bool { return asker.count() == 1 })
		if len(added(api)) != 0 {
			t.Fatal("nothing added")
		}
	})
	t.Run("added and signed in: greyed", func(t *testing.T) {
		_, api, asker, click := open(t, &yes, true, true)
		click("Claude 订阅：已加 · 只接一个 Claude 号")
		time.Sleep(50 * time.Millisecond)
		if asker.count() != 0 || len(added(api)) != 0 {
			t.Fatal("a second Claude sign-in is not offered")
		}
	})
}

// Review: this Mac's accounts not read, the Agent segment says so with 重试 as the 添加供应商 dialog does (one
// accountsReadNote): none read at all → 没查到这台电脑的登录; an older list shown → 可能不是最新. 重试 reads again.
func TestAgentsAccountsReadFails(t *testing.T) {
	t.Run("none read", func(t *testing.T) {
		api := agentsFixture()
		acc := api.accounts()
		acc.mu.Lock()
		acc.readErr = errors.New("timeout")
		acc.mu.Unlock()
		h, tt := readyAgents(t, api)
		h.waitUntil(t, "说没查到", func(appstate.Snapshot) bool { tt.Frame(); return tt.HasText("没查到这台电脑的登录") })
		if hasLabel(tt, "＋ 添加账号") {
			t.Fatal("no list, no add panel")
		}
		acc.mu.Lock()
		acc.readErr = nil
		acc.mu.Unlock()
		mustClick(t, tt, "重试")
		h.waitUntil(t, "重读后出现添加入口", func(appstate.Snapshot) bool {
			tt.Frame()
			return hasLabel(tt, "＋ 添加账号") && !tt.HasText("没查到这台电脑的登录")
		})
	})
	t.Run("older list", func(t *testing.T) {
		api := agentsFixture()
		acc := api.accounts()
		h, tt := readyAgents(t, api)
		acc.mu.Lock()
		acc.readErr = errors.New("timeout")
		acc.mu.Unlock()
		h.a.state.RefreshAccounts(context.Background())
		h.waitUntil(t, "说可能不是最新", func(appstate.Snapshot) bool {
			tt.Frame()
			return tt.HasText("没查到最新的登录，下面可能不是最新")
		})
		mustLabel(t, tt, "＋ 添加账号")
		acc.mu.Lock()
		acc.readErr = nil
		acc.mu.Unlock()
		mustClick(t, tt, "重试")
		h.waitUntil(t, "重读成功", func(appstate.Snapshot) bool {
			tt.Frame()
			return !tt.HasText("没查到最新的登录，下面可能不是最新")
		})
	})
}
