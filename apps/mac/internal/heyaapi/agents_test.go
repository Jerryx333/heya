package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestAgentsSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	var calls []string
	client.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := verifyRequest(t, r, &key.PublicKey)
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.Method == "PUT" {
			var body map[string]json.RawMessage
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatal(err)
			}
			var lanes map[string]AgentLane
			if len(body) != 2 || string(body["rev"]) != `"0123456789abcdef"` || json.Unmarshal(body["lanes"], &lanes) != nil || len(lanes) != 1 || lanes["check"].Backups == nil {
				t.Fatalf("body %s", raw)
			}
		}
		io.WriteString(w, `{"rev":"0123456789abcdef","team":{"rev":"0123456789abcdef","main":{"agent":"codex","account":"sub","model":"model","effort":"high"},"hand":{"check":{"primary":{"kind":"self"},"backups":[]}}},"agents":[{"id":"codex","label":"Codex","on":true,"installed":null,"signedIn":null,"accounts":[{"id":"sub","credential":"codex-work","apiHost":"api.anthropic.com","cost":"subscription","private":true,"trusted":false,"on":true,"default":"model@high","models":[{"id":"model","aliasOf":"concrete","label":"Model","on":true,"efforts":["low","high"],"pausedPicks":["codex/sub:model@low"]}]}]}],"labels":{"codex/sub:model":"Codex · Subscription · Model"}}`)
	})}}
	page, err := client.Agents(context.Background())
	if err != nil || page.Rev != "0123456789abcdef" || page.Team.Rev != page.Rev {
		t.Fatal(page, err)
	}
	account := page.Agents[0].Accounts[0]
	if page.Agents[0].Installed != nil || page.Agents[0].SignedIn != nil || !account.Private || account.Trusted || account.Credential != "codex-work" || len(account.Models[0].PausedPicks) != 1 || account.Models[0].AliasOf != "concrete" || account.APIHost != "api.anthropic.com" {
		t.Fatal(page)
	}
	_, err = client.ChangeAgents(context.Background(), AgentsChange{Rev: page.Rev, Lanes: map[string]AgentLane{"check": {Primary: AgentAssignment{Kind: "self"}, Backups: []AgentPick{}}}})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(calls, []string{"GET /app/agents", "PUT /app/agents/team"}) {
		t.Fatal(calls)
	}
}
func TestAgentsErrorsPreserveOnlyError(t *testing.T) {
	for _, status := range []int{400, 404, 409, 422} {
		key, keyErr := GenerateKey()
		if keyErr != nil {
			t.Fatal(keyErr)
		}
		client, clientErr := NewClient("http://127.0.0.1:8790", NewSigner(key))
		if clientErr != nil {
			t.Fatal(clientErr)
		}
		client.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(status)
			io.WriteString(w, `{"error":"后台理由","credential":"fake-secret-not-for-output"}`)
		})}}
		_, err := client.ChangeAgents(context.Background(), AgentsChange{Rev: "rev"})
		var failure *Error
		if !errors.As(err, &failure) || failure.Status != status || failure.Code != "后台理由" || strings.Contains(failure.Error(), "fake-secret-not-for-output") {
			t.Fatal("lost safe backend error")
		}
	}
}
func TestAgentPickKeyEncoding(t *testing.T) {
	p := AgentPick{Agent: "a", Account: "b", Model: "vendor/model @x+!'()*", Effort: "high"}
	if p.Key() != "a/b:vendor%2Fmodel%20%40x%2B!'()*@high" {
		t.Fatal(p.Key())
	}
}

func TestAnswerCheckSuggestionSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		if r.Method != http.MethodPost || r.URL.Path != "/app/agents/check-suggestion" {
			t.Fatal(r.Method, r.URL.Path)
		}
		if string(body) != `{"rev":"4","accept":false}` || r.Header.Get("If-Match") != `"claude/relay:kimi-test"` {
			t.Fatal("unexpected dismissal body")
		}
		io.WriteString(w, `{"rev":"5","checkSuggestion":{"pick":{"agent":"claude","account":"relay","model":"kimi-test"},"label":"Kimi","reason":"Different maker"}}`)
	})}}
	page, err := client.AnswerCheckSuggestion(context.Background(), "4", AgentPick{Agent: "claude", Account: "relay", Model: "kimi-test"}, false)
	if err != nil || page.Rev != "5" || page.CheckSuggestion == nil || page.CheckSuggestion.Pick.Model != "kimi-test" {
		t.Fatal(page, err)
	}
}
