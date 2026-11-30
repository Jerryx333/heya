package heyaapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// The feature list and a feature's calls go signed to heya, which passes them
// on as they are.
func TestPlugins(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	var seen []string
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey) // signed, the body too
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Content-Type")+" "+string(body))
		switch r.URL.Path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[{"name":"english"},{"name":"notes"}]}`)
		case "/api/plugins/english/api/typing":
			io.WriteString(w, `{"today":{"typed":2}}`)
		case "/api/plugins/english/api/practice":
			io.WriteString(w, `{"version":1}`)
		case "/api/plugins/english/api/packs/build":
			w.WriteHeader(http.StatusAccepted)
			io.WriteString(w, `{"job":{"id":"j1"}}`)
		default:
			w.WriteHeader(http.StatusBadGateway)
			io.WriteString(w, `{"error":"plugin-down"}`)
		}
	})}}
	ctx := context.Background()
	names, err := c.Plugins(ctx)
	if err != nil || !reflect.DeepEqual(names, []string{"english", "notes"}) {
		t.Fatal(names, err)
	}
	if got, err := c.Plugin(ctx, http.MethodGet, "english", "/api/practice?limit=20", nil); err != nil || string(got) != `{"version":1}` {
		t.Fatal(string(got), err)
	}
	if got, err := c.Plugin(ctx, http.MethodPost, "english", "/api/typing", []byte(`{"id":"a","seconds":3}`)); err != nil || string(got) != `{"today":{"typed":2}}` {
		t.Fatal(string(got), err)
	}
	if got, err := c.Plugin(ctx, http.MethodPost, "english", "/api/packs/build", []byte(`{}`)); err != nil || string(got) != `{"job":{"id":"j1"}}` {
		t.Fatal("202 is an answer", string(got), err)
	}
	_, err = c.Plugin(ctx, http.MethodGet, "notes", "/x", nil)
	var api *Error
	if !errors.As(err, &api) || api.Status != http.StatusBadGateway || api.Code != "plugin-down" {
		t.Fatal(err)
	}
	if seen[1] != "GET /api/plugins/english/api/practice?limit=20  " || seen[2] != `POST /api/plugins/english/api/typing application/json {"id":"a","seconds":3}` {
		t.Fatalf("%q", seen)
	}
}

func TestCircleFeatureRoutes(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	var seen []string
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		seen = append(seen, r.URL.RequestURI())
		w.Write([]byte(`{}`))
	})}}
	for _, path := range []string{"/api/circle?app=english", "/api/circle?app=english&v=2", "/api/circle?app=english&v=2&away=1&idle=301", "/api/circle?app=notes", "/api/circle/profile", "/api/circle/prefs", "/api/circle/throw", "/api/circle/earn", "/api/circle/seen", "/api/circle/other"} {
		method := "POST"
		if strings.HasPrefix(path, "/api/circle?") {
			method = "GET"
		}
		if _, err := c.Plugin(context.Background(), method, "english", path, []byte(`{}`)); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{"/api/circle?app=english", "/api/circle?app=english&v=2", "/api/circle?app=english&v=2&away=1&idle=301", "/api/plugins/english/api/circle?app=notes", "/api/circle/profile", "/api/circle/prefs", "/api/circle/throw", "/api/circle/earn", "/api/circle/seen", "/api/plugins/english/api/circle/other"}
	if !reflect.DeepEqual(seen, want) {
		t.Fatal(seen)
	}
}
