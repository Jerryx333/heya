package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTeamSignedContractAndConflict(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := verifyRequest(t, r, &key.PublicKey)
		switch r.URL.Path {
		case "/app/team":
			io.WriteString(w, `{"updatedAt":9,"dispatchOn":true,"guards":{"private-to-trusted":true},"rules":[{"id":1,"revision":3,"kind":"调研","lane":"draft","seats":["sample"],"uses":7}],"recent":[{"taskId":42,"title":"示例","pick":{"kind":null,"by":"auto","lanes":{"draft":{"seat":"sample","reason":"没判出是什么活，用默认分工"}}}}]}`)
		case "/app/ais":
			io.WriteString(w, `{"sources":[{"id":"tool:sample","label":"示例工具","kind":"tool","quotaAt":1234,"paused":true,"models":[{"seat":"sample","cost":null,"costLabel":"未核实","paused":true,"pauseReason":"来源已暂停，先恢复来源","recent":{"dispatch":{"owner":{"kind":"task","task":42},"state":"running","startedAt":1}}}]}]}`)
		case "/app/team/rules/draft":
			io.WriteString(w, `{"kind":"调研","lane":"draft","seats":["sample"],"revision":1}`)
		default:
			calls++
			var body map[string]any
			_ = json.Unmarshal(raw, &body)
			if r.Method != "DELETE" || r.URL.Path != "/app/team/rules/1" || body["expectedRevision"] != float64(3) {
				t.Errorf("wrong mutation: %s %s %v", r.Method, r.URL.Path, body)
			}
			w.WriteHeader(409)
			io.WriteString(w, `{"conflict":{"kind":"private-fake-secret","revision":4}}`)
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	ctx := context.Background()
	team, err := client.Team(ctx)
	if err != nil || team.Rules[0].Uses != 7 || team.Recent[0].Pick.Kind != nil || team.UpdatedAt != 9 {
		t.Fatal(team, err)
	}
	ais, err := client.AIs(ctx)
	if err != nil || !ais.Sources[0].Paused || ais.Sources[0].Models[0].Cost != nil || ais.Sources[0].Quota != nil {
		t.Fatal(ais, err)
	}
	if ais.Sources[0].Models[0].Recent.Dispatch.Owner.Task != 42 || ais.Sources[0].QuotaAt != 1234 {
		t.Fatal(ais)
	}
	draft, err := client.DraftTeamRule(ctx, "调研先免费")
	if err != nil || draft.Kind != "调研" || calls != 0 {
		t.Fatal(draft, err, calls)
	}
	err = client.ChangeTeam(ctx, "DELETE", "/app/team/rules/1", map[string]any{"expectedRevision": 3})
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 409 || calls != 1 {
		t.Fatal(err, calls)
	}
	if strings.Contains(err.Error(), "private-fake-secret") {
		t.Fatal("conflict leaked response body")
	}
}
func TestTaskPickDecodesWithoutInventingOldReasons(t *testing.T) {
	var task Task
	if err := json.Unmarshal([]byte(`{"id":42,"ruleOffer":{"kind":"写代码","lane":"write","seat":"sample","label":"示例 AI"},"pick":{"kind":null,"by":"auto","lanes":{"review":{"seat":null,"reason":"找不到另一家能检查的 AI"}}},"pausedAis":["sample"]}`), &task); err != nil {
		t.Fatal(err)
	}
	if task.RuleOffer == nil || *task.RuleOffer != (RuleOffer{Kind: "写代码", Lane: "write", Seat: "sample", Label: "示例 AI"}) || task.Pick.Lanes["review"].Seat != nil || task.PausedAIs[0] != "sample" {
		t.Fatal(task)
	}
	var old Task
	_ = json.Unmarshal([]byte(`{"id":1}`), &old)
	if old.Pick != nil || old.RuleOffer != nil {
		t.Fatal("old task got invented pick")
	}
}

func TestRuleOffersSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := verifyRequest(t, r, &key.PublicKey)
		paths = append(paths, r.URL.Path)
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		if r.Method != "POST" || body["taskId"] != float64(42) {
			t.Error(r.Method, body)
		}
		if strings.HasSuffix(r.URL.Path, "accept") {
			if revision, ok := body["expectedRevision"]; !ok || revision != nil {
				t.Error(body)
			}
			io.WriteString(w, `{"id":1,"revision":1}`)
		} else {
			if len(body) != 1 {
				t.Error(body)
			}
			io.WriteString(w, `{"ok":true}`)
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	for _, action := range []string{"accept", "dismiss"} {
		body := map[string]any{"taskId": int64(42)}
		if action == "accept" {
			body["expectedRevision"] = nil
		}
		if err := client.ChangeTeam(context.Background(), "POST", "/app/team/offers/"+action, body); err != nil {
			t.Fatal(err)
		}
	}
	if len(paths) != 2 || paths[0] != "/app/team/offers/accept" || paths[1] != "/app/team/offers/dismiss" {
		t.Fatal(paths)
	}
}
