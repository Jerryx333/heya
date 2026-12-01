package heyaapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"

	"reflect"
	"testing"
	"time"
)

func TestOwnerSessionCalls(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var calls []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		calls = append(calls, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/sessions":
			io.WriteString(w, `{"sessions":[{"id":"0123456789abcdef","since":123},{"id":"1111111111111111"}],"unreachable":["mac-b"]}`)
		case "/api/sessions/0123456789abcdef/seen":
			if string(body) != `{"since":123}` {
				t.Errorf("body %s", body)
			}
			w.WriteHeader(204)
		default:
			t.Errorf("path %s", r.URL.Path)
		}
	})
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP = &http.Client{Transport: sessionTransport{handler}}
	ctx := context.Background()
	list, err := c.Sessions(ctx)
	if err != nil || len(list.Sessions) != 2 || !reflect.DeepEqual(list.Unreachable, []string{"mac-b"}) {
		t.Fatal(list, err)
	}
	if err := c.MarkSessionSeen(ctx, list.Sessions[0].ID, list.Sessions[0].Since); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/sessions", "POST /api/sessions/0123456789abcdef/seen"}
	if !reflect.DeepEqual(calls, want) {
		t.Fatal(calls)
	}
}

// sessionTransport exercises signing and HTTP decoding without a listener.
type sessionTransport struct{ handler http.Handler }

func (s sessionTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Body == nil {
		r.Body = http.NoBody
	}
	recorder := httptest.NewRecorder()
	s.handler.ServeHTTP(recorder, r)
	return recorder.Result(), nil
}

func TestSessionStreamConnectionCallback(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"apiMajor":1}`)
	})}}
	c.StreamHTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: hello\ndata: {}\n\n")
	})}}
	c.Sleep = func(context.Context, time.Duration) error { return context.Canceled }
	var states []bool
	_ = c.Events(context.Background(), EventHandlers{Connection: func(online bool) { states = append(states, online) }})
	if !reflect.DeepEqual(states, []bool{true, false}) {
		t.Fatal(states)
	}
}

// A conversation read with its ETag: 304 while it holds, the whole answer
// again otherwise; the header is sent signed as before, and an older
// daemon without ETags is read as it always was.
func TestSessionMessagesETag(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var asked []string
	tag := `"abc"`
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		asked = append(asked, r.Header.Get("If-None-Match"))
		if tag == "" { // an older daemon
			io.WriteString(w, `{"messages":[{"seq":1,"role":"owner","text":"hi"}]}`)
			return
		}
		w.Header().Set("ETag", tag)
		if r.Header.Get("If-None-Match") == tag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		io.WriteString(w, `{"messages":[{"seq":1,"role":"owner","text":"hi"}]}`)
	})
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP = &http.Client{Transport: sessionTransport{handler}}
	ctx, id := context.Background(), "0123456789abcdef"
	full, err := c.SessionMessages(ctx, id, "")
	if err != nil || full.NotModified || full.ETag != `"abc"` || len(full.Messages) != 1 {
		t.Fatal(full, err)
	}
	same, err := c.SessionMessages(ctx, id, full.ETag)
	if err != nil || !same.NotModified || same.ETag != `"abc"` || same.Messages != nil {
		t.Fatal(same, err)
	}
	tag = `"def"`
	changed, err := c.SessionMessages(ctx, id, full.ETag)
	if err != nil || changed.NotModified || changed.ETag != `"def"` || len(changed.Messages) != 1 {
		t.Fatal(changed, err)
	}
	tag = ""
	old, err := c.SessionMessages(ctx, id, changed.ETag)
	if err != nil || old.NotModified || old.ETag != "" || len(old.Messages) != 1 {
		t.Fatal(old, err)
	}
	if want := []string{"", `"abc"`, `"abc"`, `"def"`}; !reflect.DeepEqual(asked, want) {
		t.Fatal(asked)
	}
}
