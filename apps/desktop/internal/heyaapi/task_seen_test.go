package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTaskSeenSignedContract(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "POST" || r.URL.Path != "/api/tasks/7/seen" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			Report string `json:"report"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Report != "task-report:abc" {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		w.WriteHeader(204)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	if err := client.MarkTaskSeen(context.Background(), 7, "task-report:abc"); err != nil {
		t.Fatal(err)
	}
	if err := client.MarkTaskSeen(context.Background(), 0, "task-report:abc"); err == nil {
		t.Fatal("invalid ID accepted")
	}
	if err := client.MarkTaskSeen(context.Background(), 7, ""); err == nil {
		t.Fatal("empty report accepted")
	}
	if calls != 1 {
		t.Fatalf("got %d requests", calls)
	}
}
