package heyaapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// providersClient talks to an httptest server that checks every request is
// signed, and hands each to answer.
func providersClient(t *testing.T, answer func(w http.ResponseWriter, r *http.Request, body []byte)) *Client {
	t.Helper()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer(w, r, verifyRequest(t, r, &key.PublicKey))
	}))
	t.Cleanup(server.Close)
	c, err := NewClient(server.URL, NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestAIProvidersContract(t *testing.T) {
	answer := `{"providers":[{"id":"deepseek","name":"DeepSeek","preset":"deepseek","keyMasked":"sk-••••3f9a","endpoints":{"chat":"https://api.deepseek.com/v1","anthropic":"https://api.deepseek.com/anthropic"},"agentsAvailable":["claude","codex"],"bound":[{"agent":"claude","account":"deepseek-claude","disabled":true,"inUse":false}]}],"legacy":[{"account":"relay","label":"中转","agent":"codex","kind":"api","legacy":true}]}`
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/ai/providers" {
			t.Fatal(r.Method, r.URL.Path)
		}
		io.WriteString(w, answer)
	})
	list, err := c.AIProviders(context.Background())
	if err != nil || list.Unreadable || len(list.Providers) != 1 || len(list.Legacy) != 1 {
		t.Fatal(list, err)
	}
	p := list.Providers[0]
	if p.ID != "deepseek" || p.Name != "DeepSeek" || p.KeyMasked != "sk-••••3f9a" || strings.Join(p.AgentsAvailable, ",") != "claude,codex" ||
		len(p.Bound) != 1 || !p.Bound[0].Disabled || p.Bound[0].Account != "deepseek-claude" || p.Bound[0].Agent != "claude" {
		t.Fatal(p)
	}
	if e := p.Endpoints; e.Chat != "https://api.deepseek.com/v1" || e.Responses != "" || e.Anthropic != "https://api.deepseek.com/anthropic" {
		t.Fatal(e)
	}
	if l := list.Legacy[0]; l.Account != "relay" || l.Label != "中转" || l.Agent != "codex" || l.Kind != "api" || !l.Legacy {
		t.Fatal(l)
	}

	answer = `{"providers":{"error":"unreadable"},"legacy":[{"account":"relay","label":"中转","agent":"codex","kind":"api","legacy":true}]}`
	list, err = c.AIProviders(context.Background())
	if err != nil || !list.Unreadable || len(list.Providers) != 0 || len(list.Legacy) != 1 {
		t.Fatal(list, err)
	}
}

func TestSetAIProviderDisabledContract(t *testing.T) {
	var paths []string
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		if r.Method != http.MethodPost || len(body) != 0 {
			t.Fatal(r.Method, string(body))
		}
		paths = append(paths, r.URL.EscapedPath())
		if strings.HasSuffix(r.URL.Path, "/disable") && strings.Contains(r.URL.Path, "busy") {
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"in-use","message":"Claude Code 正在用它做 1 个任务"}`)
			return
		}
		io.WriteString(w, `{"id":"x"}`)
	})
	if err := c.SetAIProviderDisabled(context.Background(), "deep seek", true); err != nil {
		t.Fatal(err)
	}
	if err := c.SetAIProviderDisabled(context.Background(), "kimi", false); err != nil {
		t.Fatal(err)
	}
	err := c.SetAIProviderDisabled(context.Background(), "busy", true)
	var refusal *AccountError
	if !errors.As(err, &refusal) || refusal.Code != "in-use" || refusal.Message != "Claude Code 正在用它做 1 个任务" {
		t.Fatal(err)
	}
	if strings.Join(paths, " ") != "/api/ai/providers/deep%20seek/disable /api/ai/providers/kimi/enable /api/ai/providers/busy/disable" {
		t.Fatal(paths)
	}
}

// A refusal heya answers outside the {error, message} set (403 local-only)
// stays a plain *Error with no body.
func TestAIProvidersLocalOnly(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, _ *http.Request, _ []byte) {
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"error":"local-only"}`)
	})
	_, err := c.AIProviders(context.Background())
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 403 || failure.Code != "local-only" {
		t.Fatal(err)
	}
}

// The vendor's 403 (forbidden) on any provider route comes back with heya's
// message, as the other refusals do; local-only stays above.
func TestAIProvidersForbiddenSaysHeyasMessage(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, _ *http.Request, _ []byte) {
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"error":"forbidden","message":"没有权限（403）"}`)
	})
	ctx := context.Background()
	for name, call := range map[string]func() error{
		"key":     func() error { return c.ChangeAIProviderKey(ctx, "deepseek", "sk-test") },
		"agents":  func() error { return c.SetAIProviderAgents(ctx, "deepseek", []string{"claude"}) },
		"delete":  func() error { return c.DeleteAIProvider(ctx, "deepseek") },
		"disable": func() error { return c.SetAIProviderDisabled(ctx, "deepseek", true) },
		"models":  func() error { _, err := c.RefreshAIProviderModels(ctx, "deepseek"); return err },
	} {
		var refusal *AccountError
		if err := call(); !errors.As(err, &refusal) || refusal.Code != "forbidden" || refusal.Message != "没有权限（403）" {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestProviderMigrationContract(t *testing.T) {
	calls := 0
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		if r.Method == http.MethodGet {
			io.WriteString(w, `{"providers":[],"legacy":[],"migration":{"failed":[{"id":"old","name":"示例","reason":"这家没有 API 密钥","reasonCode":"missing-key","at":"2026-11-23T00:00:00Z"}]}}`)
			return
		}
		calls++
		if r.Method != http.MethodPost || r.URL.Path != "/api/ai/providers/migrate" || len(body) != 0 {
			t.Fatal(r.Method, r.URL.Path)
		}
		if calls == 1 {
			io.WriteString(w, `{"failed":[],"migrated":["old"]}`)
			return
		}
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"error":"local-only"}`)
	})
	list, err := c.AIProviders(context.Background())
	if err != nil || len(list.Migration.Failed) != 1 || list.Migration.Failed[0].Reason != "这家没有 API 密钥" || list.Migration.Failed[0].ReasonCode != "missing-key" {
		t.Fatal(list, err)
	}
	if err = c.MigrateAIProviders(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err = c.MigrateAIProviders(context.Background()); err == nil {
		t.Fatal("local-only refusal lost")
	}
}
