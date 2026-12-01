package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

func TestLocalCLIStates(t *testing.T) {
	yes, no := true, false
	for _, tc := range []struct {
		name, status string
		cli          heyaapi.LocalCLI
		button       bool
	}{
		{"signed-in", "已登录", heyaapi.LocalCLI{SignedIn: &yes}, true},
		{"signed-out", "没登录：先在终端里登录", heyaapi.LocalCLI{SignedIn: &no}, false},
		{"too-old", "版本太低（要 0.165.0 以上）", heyaapi.LocalCLI{SignedIn: &yes, TooOld: true}, false},
		{"added", "已加入", heyaapi.LocalCLI{SignedIn: &yes, Added: true}, false},
		{"unknown-login", "登录状态未核实：先在终端里检查", heyaapi.LocalCLI{}, false},
		{"unknown-version", "查不到版本（要 0.165.0 以上）", heyaapi.LocalCLI{SignedIn: &yes}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cli := tc.cli
			cli.CLI, cli.Kind, cli.Found, cli.Version, cli.MinVersion = "Codex", "chatgpt", true, "0.166.0", "0.165.0"
			if tc.name == "unknown-version" {
				cli.Version = ""
			}
			a := &App{}
			tt := ui.NewTester(func(c *ui.Context) { a.accountLocalCLIs(c, []heyaapi.LocalCLI{cli}, false) }, 760, 300)
			mustLabel(t, tt, "这台 Mac 上发现")
			if !tt.HasText(tc.status) || hasLabel(tt, "加入 Codex") != tc.button {
				t.Fatalf("status/button: %v", tt.Texts())
			}
		})
	}
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) { a.accountLocalCLIs(c, []heyaapi.LocalCLI{{CLI: "Codex"}}, false) }, 760, 300)
	if tt.HasText("这台 Mac 上发现") {
		t.Fatal("nothing installed must hide the block")
	}
}

func TestLocalCLIAddAndTerminalLogin(t *testing.T) {
	for _, kind := range []string{"chatgpt", "claude"} {
		t.Run(kind, func(t *testing.T) {
			api := &testAPI{}
			yes := true
			cli := heyaapi.LocalCLI{Kind: kind, CLI: "Codex", Found: true, Version: "9.0.0", SignedIn: &yes, MinVersion: "0.165.0"}
			if kind == "claude" {
				cli.CLI = "Claude Code"
			}
			api.accounts().list.Local = []heyaapi.LocalCLI{cli}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.state.RefreshAccounts(context.Background())
			tt := ui.NewTester(func(c *ui.Context) { h.a.accountAdd(c, h.a.state.AccountsView(), false, false) }, 760, 400)
			mustClick(t, tt, "加入 "+cli.CLI)
			waitFor(t, func() bool {
				a := api.accounts()
				a.mu.Lock()
				defer a.mu.Unlock()
				return len(a.added) == 1 && a.added[0] == (heyaapi.NewAccount{Kind: kind, Local: true})
			})
			waitFor(t, func() bool { return h.a.state.AccountsView().List.Local[0].Added })
			tt.Frame()
			if hasLabel(tt, "加入 "+cli.CLI) || !tt.HasText("已加入") {
				t.Fatal(tt.Texts())
			}
			// Both local source kinds explain terminal sign-in; no browser action.
			signedOut := false
			account := heyaapi.Account{SignedIn: &signedOut, Name: "mine", Kind: kind, Label: "本机", Local: kind == "chatgpt"}
			tt = ui.NewTester(func(c *ui.Context) {
				ui.Column(c).Gap(6).Children(func() {
					h.a.aiAccountMenu(c, account, false, false)
					h.a.aiAccountNotes(c, account)
				})
			}, 760, 300)
			*h.a.agentMenu("card:account:mine") = true
			tt.Frame()
			if hasLabel(tt, "重新登录 本机") || !tt.HasText("在终端里登录") {
				t.Fatal(tt.Texts())
			}
		})
	}
}

func TestLocalCLIShots(t *testing.T) {
	yes := true
	a := &App{}
	list := &heyaapi.AccountsResponse{Local: []heyaapi.LocalCLI{
		{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.318", SignedIn: &yes, MinVersion: "2.1.295"},
		{Kind: "chatgpt", CLI: "Codex", Found: true, Version: "0.166.0", SignedIn: &yes, MinVersion: "0.165.0"},
	}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Padding(24).Background(kit.Colors(c.Theme().Dark).Card).Children(func() { a.accountAdd(c, appstate.AccountsView{List: list}, false, false) })
	}, 800, 360)
	for _, dark := range []bool{false, true} {
		tt.SetDark(dark)
		tt.Frame()
		mustLabel(t, tt, "这台 Mac 上发现")
		mustLabel(t, tt, "ChatGPT 订阅")
		mustLabel(t, tt, "API 密钥")
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			saveShot(t, tt, filepath.Join(dir, "local-cli-"+map[bool]string{false: "light", true: "dark"}[dark]+".png"))
		}
	}
}

func TestLocalCLIAddRefusal(t *testing.T) {
	api := &testAPI{}
	yes := true
	api.accounts().list.Local = []heyaapi.LocalCLI{{Kind: "chatgpt", CLI: "Codex", Found: true, Version: "0.166.0", SignedIn: &yes}}
	api.accounts().err = &heyaapi.AccountError{Code: "cli-missing", Message: "这台 Mac 上没找到 CLI"}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.a.state.RefreshAccounts(context.Background())
	h.waitUntil(t, "Agent 页", func(s appstate.Snapshot) bool { return h.a.state.AgentsView().Page != nil })
	tt := ui.NewTester(func(c *ui.Context) { h.a.agentsTab(c, h.a.state.Snapshot()) }, 900, 1400)
	mustClick(t, tt, "＋ 添加账号")
	tt.Frame()
	mustClick(t, tt, "加入 Codex")
	waitFor(t, func() bool { return h.a.state.AccountsView().Error != "" })
	tt.Frame()
	mustLabel(t, tt, "这台 Mac 上没找到 CLI")
	if h.a.state.AccountsView().List.Local[0].Added {
		t.Fatal("failed addition shown as added")
	}
}
