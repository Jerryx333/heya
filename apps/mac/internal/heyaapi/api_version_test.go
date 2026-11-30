package heyaapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestAPIVersion(t *testing.T) {
	for _, tc := range []struct {
		name, body, code string
		status           int
		bad              bool
	}{
		{"current", `{"apiMajor":1}`, "", 200, false},
		{"missing", `{}`, "backend-too-old", 200, false},
		{"old", `{"apiMajor":0}`, "backend-too-old", 200, false},
		{"future", `{"apiMajor":2}`, "api-incompatible", 200, false},
		{"fraction", `{"apiMajor":1.5}`, "", 200, true},
		{"string", `{"apiMajor":"1"}`, "", 200, true},
		{"starting", `{"error":"starting"}`, "starting", 503, false},
		{"locked", `{"error":"account-removed"}`, "account-removed", 403, false},
		{"no status route", `{"error":"not-found"}`, "backend-too-old", 404, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/status" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			key, _ := GenerateKey()
			c := newSignedClient(t, server, NewSigner(key))
			c.StartingRetries = -1
			err := c.CheckAPIVersion(context.Background())
			if tc.bad {
				if !errors.Is(err, ErrBadResponse) {
					t.Fatalf("%v", err)
				}
				return
			}
			if tc.code == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var failure *Error
			if !errors.As(err, &failure) || failure.Code != tc.code {
				t.Fatalf("%v", err)
			}
		})
	}
}

func TestSSERechecksAPIVersionAfterDisconnect(t *testing.T) {
	checks, streams := 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/status" {
			checks++
			if checks == 1 {
				fmt.Fprint(w, `{"apiMajor":1}`)
			} else {
				fmt.Fprint(w, `{}`)
			}
			return
		}
		streams++
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {}\n\n")
	}))
	defer server.Close()
	key, _ := GenerateKey()
	c := newSignedClient(t, server, NewSigner(key))
	c.Sleep = func(context.Context, time.Duration) error { return nil }
	err := c.Events(context.Background(), EventHandlers{})
	var failure *Error
	if !errors.As(err, &failure) || failure.Code != "backend-too-old" || checks != 2 || streams != 1 {
		t.Fatalf("err=%v checks=%d streams=%d", err, checks, streams)
	}
}
