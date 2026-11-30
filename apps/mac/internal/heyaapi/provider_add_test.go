package heyaapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIPresetsContract(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/ai/presets" {
			t.Fatal(r.Method, r.URL.Path)
		}
		io.WriteString(w, `{"groups":[{"id":"vendors","label":"vendors","items":[{"id":"deepseek","name":"DeepSeek","agents":["claude","codex"]},{"id":"odd","name":"Odd","agents":null}]},{"id":"relays","label":"relays","items":[{"id":"openrouter","name":"OpenRouter","agents":["claude"]}]}]}`)
	})
	groups, err := c.AIPresets(context.Background())
	if err != nil || len(groups) != 2 || groups[0].ID != "vendors" || groups[1].Label != "relays" || len(groups[0].Items) != 2 {
		t.Fatal(groups, err)
	}
	deepseek, odd := groups[0].Items[0], groups[0].Items[1]
	if deepseek.ID != "deepseek" || deepseek.Name != "DeepSeek" || deepseek.Agents == nil || strings.Join(*deepseek.Agents, ",") != "claude,codex" {
		t.Fatal(deepseek)
	}
	if odd.Agents != nil {
		t.Fatal("null agents is not known:", *odd.Agents)
	}
}

// freshKey is a key made up for one test, so that no fixture can hold it.
func freshKey(t *testing.T) string {
	t.Helper()
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return "sk-test-" + hex.EncodeToString(b)
}

func TestAddAIProviderContract(t *testing.T) {
	key := freshKey(t)
	var bodies []map[string]any
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/ai/providers" {
			t.Fatal(r.Method, r.URL.Path)
		}
		var got map[string]any
		if err := json.Unmarshal(body, &got); err != nil {
			t.Fatal(err)
		}
		bodies = append(bodies, got)
		switch len(bodies) {
		case 1:
			io.WriteString(w, `{"id":"deepseek","accounts":["deepseek-claude","deepseek-codex"]}`)
		case 2:
			w.WriteHeader(http.StatusBadRequest)
			io.WriteString(w, `{"error":"bad-key","message":"密钥不对：拉取模型清单被拒绝（401）"}`)
		case 3:
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"exists","message":"连接工具里已经有 DeepSeek，可以直接用它，或者给它换密钥","existing":"deepseek"}`)
		case 4:
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, `{"error":"forbidden","message":"没有权限（403）"}`)
		case 5:
			w.WriteHeader(http.StatusPaymentRequired)
			io.WriteString(w, `{"error":"no-balance","message":"余额不够"}`)
		case 6:
			w.WriteHeader(http.StatusBadGateway)
			io.WriteString(w, `{"error":"network","message":"连不上这个供应商"}`)
		default:
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, `{"error":"local-only"}`)
		}
	})
	ctx := context.Background()
	added, err := c.AddAIProvider(ctx, NewAIProvider{Preset: "deepseek", Key: key, Agents: []string{"claude", "codex"}})
	if err != nil || added.ID != "deepseek" || strings.Join(added.Accounts, ",") != "deepseek-claude,deepseek-codex" {
		t.Fatal(added, err)
	}
	if b := bodies[0]; len(b) != 3 || b["preset"] != "deepseek" || b["key"] != key || fmt.Sprint(b["agents"]) != "[claude codex]" {
		t.Fatal(b)
	}
	custom := NewAIProvider{Custom: &AICustomProvider{Name: "My relay", Anthropic: "https://relay.example.com"}, Key: key, Agents: []string{"claude"}}
	for _, want := range []struct{ code, message, existing string }{
		{"bad-key", "密钥不对：拉取模型清单被拒绝（401）", ""},
		{"exists", "连接工具里已经有 DeepSeek，可以直接用它，或者给它换密钥", "deepseek"},
		{"forbidden", "没有权限（403）", ""},
		{"no-balance", "余额不够", ""},
		{"network", "连不上这个供应商", ""},
	} {
		_, err := c.AddAIProvider(ctx, custom)
		var refusal *AccountError
		if !errors.As(err, &refusal) || refusal.Code != want.code || refusal.Message != want.message || refusal.Existing != want.existing {
			t.Fatal(want.code, err)
		}
		if strings.Contains(err.Error(), key) {
			t.Fatal("the error prints the key")
		}
	}
	b := bodies[1]
	if _, ok := b["preset"]; ok || len(b) != 3 || b["key"] != key {
		t.Fatal(b)
	}
	if cu, _ := b["custom"].(map[string]any); len(cu) != 2 || cu["name"] != "My relay" || cu["anthropic"] != "https://relay.example.com" {
		t.Fatal(b["custom"])
	}
	_, err = c.AddAIProvider(ctx, custom)
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 403 || failure.Code != "local-only" {
		t.Fatal(err)
	}
	for _, text := range []string{fmt.Sprint(custom), fmt.Sprintf("%v", custom), fmt.Sprintf("%+v", custom), fmt.Sprintf("%#v", custom)} {
		if strings.Contains(text, key) {
			t.Fatalf("%q prints the key", text)
		}
	}
}
