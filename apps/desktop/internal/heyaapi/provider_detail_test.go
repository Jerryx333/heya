package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

// A new key goes in a {key} body to …/key; a refusal keeps heya's code and
// message and never prints the key.
func TestChangeAIProviderKeyContract(t *testing.T) {
	key := freshKey(t)
	calls := 0
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		calls++
		if r.Method != http.MethodPost || r.URL.EscapedPath() != "/api/ai/providers/deep%20seek/key" {
			t.Fatal(r.Method, r.URL.EscapedPath())
		}
		var got map[string]any
		if err := json.Unmarshal(body, &got); err != nil || len(got) != 1 || got["key"] != key {
			t.Fatal("the body is {key}", err)
		}
		if calls == 1 {
			io.WriteString(w, `{"id":"deep seek"}`)
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"bad-key","message":"密钥不对：拉取模型清单被拒绝（401）"}`)
	})
	ctx := context.Background()
	if err := c.ChangeAIProviderKey(ctx, "deep seek", key); err != nil {
		t.Fatal(err)
	}
	err := c.ChangeAIProviderKey(ctx, "deep seek", key)
	var refusal *AccountError
	if !errors.As(err, &refusal) || refusal.Code != "bad-key" || refusal.Message != "密钥不对：拉取模型清单被拒绝（401）" {
		t.Fatal(err)
	}
	if strings.Contains(err.Error(), key) {
		t.Fatal("the error prints the key")
	}
}

// …/models has an empty body and answers {id, models}.
func TestRefreshAIProviderModelsContract(t *testing.T) {
	calls := 0
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		calls++
		if r.Method != http.MethodPost || r.URL.Path != "/api/ai/providers/deepseek/models" || len(body) != 0 {
			t.Fatal(r.Method, r.URL.Path, string(body))
		}
		if calls == 1 {
			io.WriteString(w, `{"id":"deepseek","models":["deepseek-chat","deepseek-reasoner"]}`)
			return
		}
		w.WriteHeader(http.StatusBadGateway)
		io.WriteString(w, `{"error":"other","message":"拉取模型清单没有成功"}`)
	})
	models, err := c.RefreshAIProviderModels(context.Background(), "deepseek")
	if err != nil || strings.Join(models, ",") != "deepseek-chat,deepseek-reasoner" {
		t.Fatal(models, err)
	}
	_, err = c.RefreshAIProviderModels(context.Background(), "deepseek")
	var refusal *AccountError
	if !errors.As(err, &refusal) || refusal.Code != "other" || refusal.Message != "拉取模型清单没有成功" {
		t.Fatal(err)
	}
}

// …/agents takes {agents}; in-use is a 409 with heya's message.
func TestSetAIProviderAgentsContract(t *testing.T) {
	var bodies []string
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/ai/providers/deepseek/agents" {
			t.Fatal(r.Method, r.URL.Path)
		}
		bodies = append(bodies, string(body))
		if len(bodies) == 2 {
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"in-use","message":"deepseek-codex 正被座位或主会话用着，先换掉再删"}`)
			return
		}
		io.WriteString(w, `{"id":"deepseek"}`)
	})
	ctx := context.Background()
	if err := c.SetAIProviderAgents(ctx, "deepseek", []string{"claude", "codex"}); err != nil {
		t.Fatal(err)
	}
	err := c.SetAIProviderAgents(ctx, "deepseek", []string{"claude"})
	var refusal *AccountError
	if !errors.As(err, &refusal) || refusal.Code != "in-use" || refusal.Message != "deepseek-codex 正被座位或主会话用着，先换掉再删" {
		t.Fatal(err)
	}
	if strings.Join(bodies, " ") != `{"agents":["claude","codex"]} {"agents":["claude"]}` {
		t.Fatal(bodies)
	}
}

// DELETE /api/ai/providers/<id>, no body; in-use and not-found come back
// with heya's words.
func TestDeleteAIProviderContract(t *testing.T) {
	calls := 0
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		calls++
		if r.Method != http.MethodDelete || r.URL.Path != "/api/ai/providers/kimi" || len(body) != 0 {
			t.Fatal(r.Method, r.URL.Path, string(body))
		}
		switch calls {
		case 1:
			io.WriteString(w, `{"id":"kimi"}`)
		case 2:
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"in-use","message":"kimi-claude 正被座位或主会话用着，先换掉再删"}`)
		default:
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"error":"not-found","message":"没有叫 kimi 的供应商"}`)
		}
	})
	ctx := context.Background()
	if err := c.DeleteAIProvider(ctx, "kimi"); err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"in-use", "not-found"} {
		err := c.DeleteAIProvider(ctx, "kimi")
		var refusal *AccountError
		if !errors.As(err, &refusal) || refusal.Code != code || refusal.Message == "" {
			t.Fatal(code, err)
		}
	}
}

// invalid comes with no message: the code is kept for the page to say it.
func TestProviderDetailInvalidHasNoMessage(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, _ *http.Request, _ []byte) {
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"invalid"}`)
	})
	err := c.SetAIProviderAgents(context.Background(), "deepseek", []string{"claude"})
	var refusal *AccountError
	if !errors.As(err, &refusal) || refusal.Code != "invalid" || refusal.Message != "" {
		t.Fatal(err)
	}
}
