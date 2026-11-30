package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSuggestContract(t *testing.T) {
	busy := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/suggest" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			Text   string `json:"text"`
			TaskID int64  `json:"taskId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Text != "zoom should" || body.TaskID != 42 {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		if busy {
			w.WriteHeader(503)
			w.Write([]byte(`{"error":"busy"}`))
			return
		}
		w.Write([]byte(`{"suffix":" support pinch"}`))
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	if got, err := client.Suggest(context.Background(), "zoom should", 42); err != nil || got != " support pinch" {
		t.Fatalf("got %q, %v", got, err)
	}
	// No model configured: no grey text, no error, no retry.
	busy = true
	if got, err := client.Suggest(context.Background(), "zoom should", 42); err != nil || got != "" {
		t.Fatalf("busy: %q, %v", got, err)
	}
}
