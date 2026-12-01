package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// MoveTask is PUT /api/tasks/:id/cwd with the whole directory.
func TestMoveTaskContract(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || r.URL.Path != "/api/tasks/7/cwd" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body) != 1 || body["cwd"] != "/srv/code/aiw" {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"cwd":"/srv/code/aiw","changed":true,"restart":true}`))
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	moved, err := client.MoveTask(context.Background(), 7, "/srv/code/aiw")
	if err != nil || moved != (TaskMoved{Cwd: "/srv/code/aiw", Changed: true, Restart: true}) {
		t.Fatalf("got %+v, %v", moved, err)
	}
	var task Task
	if err := json.Unmarshal([]byte(`{"id":7,"dir":"aiw","cwd":"/srv/code/aiw","cwdAuto":"path"}`), &task); err != nil || task.Cwd != "/srv/code/aiw" || task.CwdAuto != "path" {
		t.Fatalf("task %+v, %v", task, err)
	}
}
