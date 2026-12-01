package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestPinTaskContract: PUT /api/tasks/<id>/pin with {"pinned":…}, 204.
func TestPinTaskContract(t *testing.T) {
	var got []bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" || r.URL.Path != "/api/tasks/7/pin" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body) != 1 {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		pinned, _ := body["pinned"].(bool)
		got = append(got, pinned)
		w.WriteHeader(204)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	if err := client.PinTask(context.Background(), 7, true); err != nil {
		t.Fatal(err)
	}
	if err := client.PinTask(context.Background(), 7, false); err != nil {
		t.Fatal(err)
	}
	if err := client.PinTask(context.Background(), 0, true); err == nil {
		t.Fatal("invalid ID accepted")
	}
	if len(got) != 2 || !got[0] || got[1] {
		t.Fatalf("got %v", got)
	}
}

// TestLaterTaskContract: PUT /api/tasks/<id>/later with {"later":…}, 204.
func TestLaterTaskContract(t *testing.T) {
	var got []bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" || r.URL.Path != "/api/tasks/7/later" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body) != 1 {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		later, _ := body["later"].(bool)
		got = append(got, later)
		w.WriteHeader(204)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	if err := client.LaterTask(context.Background(), 7, true); err != nil {
		t.Fatal(err)
	}
	if err := client.LaterTask(context.Background(), 7, false); err != nil {
		t.Fatal(err)
	}
	if err := client.LaterTask(context.Background(), 0, true); err == nil {
		t.Fatal("invalid ID accepted")
	}
	if len(got) != 2 || !got[0] || got[1] {
		t.Fatalf("got %v", got)
	}
}
