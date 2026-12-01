package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: a 号's last fault (GET /app/ais accounts[].fault) is said on its row, the way it is paid: a subscription's
// lost sign-in 登录过期, used up 额度用完; a key billed by use 密钥不对, 余额不够 (API provider rows by the entries they are
// bound to); anything else 出错了 — each「· 上次使用时发现」. What the row knows now is said instead (没登录); no fault,
// nothing.
func TestAIProviderLastFault(t *testing.T) {
	no := false
	api := providersFixture(t)
	td := api.teamData()
	td.mu.Lock()
	fault := func(kind string) *heyaapi.AIAccountFault { return &heyaapi.AIAccountFault{Kind: kind, At: 1} }
	td.ais.Accounts = []heyaapi.AIAccount{
		{ID: "codex/sub", Label: "订阅甲", Billing: "subscription", Entries: []string{"codex/sub"}, Fault: fault("auth")},
		{ID: "claude/default", Label: "订阅乙", Billing: "subscription", Entries: []string{"claude/default"}, Fault: fault("quota")},
		{ID: "chatgpt/main", Label: "订阅丙", Billing: "subscription", Entries: []string{"chatgpt/main"}, Fault: fault("other")},
		{ID: "chatgpt/off", Label: "订阅丁", Billing: "subscription", Entries: []string{"chatgpt/off"}, SignedIn: &no, Fault: fault("auth")},
		{ID: "codex/fine", Label: "订阅戊", Billing: "subscription", Entries: []string{"codex/fine"}},
		{ID: "claude/ds-claude", Label: "DeepSeek", Billing: "metered", Entries: []string{"claude/ds-claude"}, Fault: fault("quota")},
		{ID: "claude/kimi-claude", Label: "Kimi", Billing: "metered", Entries: []string{"claude/kimi-claude"}, Fault: fault("auth")},
	}
	td.mu.Unlock()
	_, tt := readyProviders(t, api)
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "provider-faults.png"))
	}
	for _, want := range []string{"登录过期 · 上次使用时发现", "额度用完 · 上次使用时发现", "出错了 · 上次使用时发现", "余额不够 · 上次使用时发现", "密钥不对 · 上次使用时发现"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q: %v", want, tt.Texts())
		}
	}
	texts := tt.Texts()
	count := 0
	for _, text := range texts {
		if text == "登录过期 · 上次使用时发现" {
			count++
		}
	}
	if count != 1 {
		t.Errorf("only 订阅甲 says 登录过期 (订阅丁 is 没登录 now, 订阅戊 has none): %d", count)
	}
}

//: an older heya sends no fault: rows say nothing more.
func TestAIProviderNoFaultFromOlderHeya(t *testing.T) {
	_, tt := readyProviders(t, providersFixture(t))
	tt.Frame()
	for _, text := range tt.Texts() {
		if strings.Contains(text, "上次使用时发现") {
			t.Fatalf("no fault said: %q", text)
		}
	}
}
