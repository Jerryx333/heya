package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestSkillsSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var calls []string
	var bodies []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := verifyRequest(t, r, &key.PublicKey)
		calls = append(calls, r.Method+" "+r.URL.Path)
		var body map[string]any
		if len(raw) > 0 && json.Unmarshal(raw, &body) != nil {
			t.Error("invalid JSON request")
		}
		bodies = append(bodies, body)
		switch r.URL.Path {
		case "/api/skills", "/api/skills/refresh":
			io.WriteString(w, `{"managed":true,"installed":[{"name":"sample","group":"own","origin":{"kind":"github","source":{"url":"https://example.com/repo","owner":"sample","repo":"repo","commit":"1234567890","path":"skill"}},"enabled":true,"uses":{"scripts":["run.sh"],"network":"unknown","secrets":"yes","declared":false,"hints":["curl"],"notes":[]},"changed":true,"problem":null,"update":{"version":2},"withdrawn":{"reason":"示例理由","blocked":true}}],"available":[{"name":"text","title":"文字方法","description":"一句说明","version":1,"sha256":"abc","bytes":123,"minApi":1,"uses":{"network":"no","secrets":"no","declared":true,"notes":["无需联网"]}}],"elsewhere":[{"name":"shared","description":"别处的一套方法","program":"claude","dir":"/Users/x/.claude/skills/shared"}],"catalog":{"fetchedAt":"2026-11-11T00:00:00Z","error":"network"}}`)
		case "/api/skills/plan":
			io.WriteString(w, `{"id":"preview","name":"sample","origin":{"kind":"store","version":2,"sha256":"abc"},"files":[{"path":"run.sh","bytes":20}],"bytes":20,"uses":{"scripts":["run.sh"]},"replaces":{"group":"store","version":1,"changed":true},"confirm":["scripts","replace-changed"]}`)
		case "/api/skills/apply":
			io.WriteString(w, `{"name":"sample"}`)
		default:
			io.WriteString(w, `{"ok":true}`)
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	ctx := context.Background()
	list, err := client.Skills(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !list.Managed || !list.Installed[0].Withdrawn.Blocked || list.Installed[0].Origin.Source.Commit != "1234567890" || list.Installed[0].Problem != nil || list.Installed[0].Update.Version != 2 || list.Available[0].Title != "文字方法" || *list.Catalog.Error != "network" {
		t.Fatal("lost list fields")
	}
	if len(list.Elsewhere) != 1 || list.Elsewhere[0].Name != "shared" || list.Elsewhere[0].Program != "claude" || list.Elsewhere[0].Dir != "/Users/x/.claude/skills/shared" {
		t.Fatal("lost the other programs' skills")
	}
	if _, err = client.RefreshSkills(ctx); err != nil {
		t.Fatal(err)
	}
	for _, request := range []SkillPlanRequest{
		{From: &SkillSource{Store: "sample"}}, {From: &SkillSource{Path: "/tmp/example-skill"}},
		{From: &SkillSource{Github: "https://example.com/repo"}}, {Update: "sample"},
	} {
		plan, e := client.PlanSkill(ctx, request)
		if e != nil || plan.ID != "preview" || plan.Replaces.Version == nil || *plan.Replaces.Version != 1 || plan.Files[0].Bytes != 20 || len(plan.Confirm) != 2 {
			t.Fatal("lost plan fields", e)
		}
	}
	if name, e := client.ApplySkill(ctx, "preview", []string{"scripts", "replace-changed"}); e != nil || name != "sample" {
		t.Fatal(e)
	}
	if _, err = client.ApplySkill(ctx, "text", nil); err != nil {
		t.Fatal(err)
	}
	if err = client.SetSkillEnabled(ctx, "sample", false); err != nil {
		t.Fatal(err)
	}
	if err = client.RemoveSkill(ctx, "sample"); err != nil {
		t.Fatal(err)
	}
	if err = client.BorrowSkill(ctx, "sample"); err != nil {
		t.Fatal(err)
	}
	if err = client.UnborrowSkill(ctx, "sample"); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/skills", "POST /api/skills/refresh", "POST /api/skills/plan", "POST /api/skills/plan", "POST /api/skills/plan", "POST /api/skills/plan", "POST /api/skills/apply", "POST /api/skills/apply", "POST /api/skills/set", "POST /api/skills/remove", "POST /api/skills/borrow", "POST /api/skills/unborrow"}
	if !reflect.DeepEqual(calls, want) {
		t.Fatal(calls)
	}
	expected := []string{`{"from":{"store":"sample"}}`, `{"from":{"path":"/tmp/example-skill"}}`, `{"from":{"github":"https://example.com/repo"}}`, `{"update":"sample"}`, `{"id":"preview","confirmed":["scripts","replace-changed"]}`, `{"id":"text","confirmed":[]}`, `{"name":"sample","enabled":false}`, `{"name":"sample"}`, `{"name":"sample"}`, `{"name":"sample"}`}
	for i, raw := range expected {
		var want map[string]any
		_ = json.Unmarshal([]byte(raw), &want)
		if !reflect.DeepEqual(bodies[i+2], want) {
			t.Fatalf("request %d differs", i)
		}
	}
}
func TestSkillErrorsDoNotLeakServerMessages(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	secret := "fake-secret-that-must-not-escape"
	for code, status := range map[string]int{"invalid": 400, "unsafe-path": 400, "too-large": 400, "unknown-skill": 404, "plan-gone": 404, "conflict": 409, "needs-confirm": 409, "blocked": 409, "busy": 409, "builtin": 409, "unmanaged": 403, "local-only": 403, "signature": 502, "integrity": 502, "rollback": 502, "network": 502} {
		t.Run(code, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": code, "message": secret, "detail": secret})
			}))
			defer server.Close()
			client := newSignedClient(t, server, NewSigner(key))
			_, err := client.PlanSkill(context.Background(), SkillPlanRequest{Update: "sample"})
			var failure *Error
			if !errors.As(err, &failure) || failure.Status != status || failure.Code != code || calls != 1 {
				t.Fatal("wrong error or retried mutation")
			}
			if strings.Contains(fmt.Sprintf("%v %#v", err, err), secret) {
				t.Fatal("leaked server secret")
			}
		})
	}
}
