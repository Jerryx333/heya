package heyaapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReopenTaskContract(t *testing.T) {
	answers := map[string]struct {
		status int
		body   string
	}{
		"/api/tasks/1/reopen": {200, `{"status":"idle","resumed":true}`},
		"/api/tasks/2/reopen": {200, `{"status":"idle","resumed":false,"note":"没能续上原来的对话"}`},
		"/api/tasks/3/reopen": {200, `{"status":"running"}`},
		"/api/tasks/4/reopen": {409, `{"error":"task-state","status":"closing"}`},
		"/api/tasks/5/reopen": {409, `{"error":"task-state","status":"stopped","note":"没有重新打开：这台跑不了这单选的模型（那台没有这个模型）。要换模型就重新开一单。"}`},
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		answer, ok := answers[r.URL.Path]
		if r.Method != "POST" || !ok || string(body) != "{}" {
			t.Errorf("unexpected %s %s %q", r.Method, r.URL.Path, body)
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(answer.status)
		_, _ = w.Write([]byte(answer.body))
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	ctx := context.Background()
	if got, err := client.ReopenTask(ctx, 1); err != nil || got.Status != "idle" || got.Resumed == nil || !*got.Resumed {
		t.Fatalf("resumed: %+v %v", got, err)
	}
	if got, err := client.ReopenTask(ctx, 2); err != nil || got.Resumed == nil || *got.Resumed || got.Note != "没能续上原来的对话" {
		t.Fatalf("fresh: %+v %v", got, err)
	}
	if got, err := client.ReopenTask(ctx, 3); err != nil || got.Status != "running" || got.Resumed != nil {
		t.Fatalf("open already: %+v %v", got, err)
	}
	if got, err := client.ReopenTask(ctx, 4); err != nil || !got.Conflict || got.Status != "closing" {
		t.Fatalf("conflict: %+v %v", got, err)
	}
	//: its model cannot run here; the refusal says why.
	if got, err := client.ReopenTask(ctx, 5); err != nil || !got.Conflict || got.Status != "stopped" || !strings.Contains(got.Note, "跑不了这单选的模型") {
		t.Fatalf("model refusal: %+v %v", got, err)
	}
	if got, _ := client.ReopenTask(ctx, 4); got.Note != "" {
		t.Fatalf("a plain conflict has no note: %+v", got)
	}
	if _, err := client.ReopenTask(ctx, 0); err == nil {
		t.Fatal("invalid ID accepted")
	}
}
