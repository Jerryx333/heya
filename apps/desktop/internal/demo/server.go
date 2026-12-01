//go:build js && wasm

// Package demo is the heya behind Heya's website demo (decided):
// an http.Handler in the page that the real heyaapi.Client talks to, so the
// App runs as it does on a Mac and only what heya answers is made up. Nothing
// leaves the page. See docs/design/web-demo.md.
package demo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// Server is the demo's heya. All its state is w, changed under mu only; every
// change bumps w.version and pushes frames to the open streams.
type Server struct {
	mu      sync.Mutex
	now     func() time.Time
	w       *world
	streams map[chan frame]struct{}
	missing map[string]bool
	english Plugin
	paused  bool
}

// Plugin answers a feature's requests: English's, in the page.
type Plugin interface {
	Call(ctx context.Context, method, path string, body []byte) (int, []byte)
}

type Options struct {
	Now     func() time.Time
	English Plugin
}

func New(o Options) *Server {
	if o.Now == nil {
		o.Now = time.Now
	}
	s := &Server{now: o.Now, streams: map[chan frame]struct{}{}, missing: map[string]bool{}, english: o.English}
	s.w = seed(o.Now())
	return s
}

// NewClient is appstate.Deps.NewClient: the real client, its requests
// answered by s in the page.
func (s *Server) NewClient(base string, signer *heyaapi.Signer) (appstate.API, error) {
	c, err := heyaapi.NewClient(base, signer)
	if err != nil {
		return nil, err
	}
	rt := roundTripper{s}
	for _, h := range []*http.Client{c.HTTP, c.StreamHTTP, c.UploadHTTP, c.SlowHTTP} {
		h.Transport = rt
	}
	return c, nil
}

// Missing is the requests no route answered, "GET /api/x": the pages that
// made them show their empty or failed state. The walk-through wants none.
func (s *Server) Missing() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, 0, len(s.missing))
	for k := range s.missing {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Run moves the stories along until ctx ends: every half second the beats
// that are due happen, unless the page is in the background.
func (s *Server) Run(ctx context.Context) {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.step()
		}
	}
}

// step runs the beats that are due; a beat that panics is dropped, not the page.
func (s *Server) step() {
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() {
		if p := recover(); p != nil {
			fmt.Println("demo: beat panic", p)
		}
	}()
	if !s.paused && s.w.tick(s.now()) {
		s.changedLocked()
	}
}

// Pause holds the stories while the page is hidden; back, they go on from
// where they were, not all at once.
func (s *Server) Pause(hidden bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.paused == hidden {
		return
	}
	s.paused = hidden
	if !hidden {
		s.w.shift(s.now())
	}
	s.w.pausedAt = s.now()
}

type roundTripper struct{ s *Server }

func (rt roundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Path == "/api/events" {
		return rt.s.events(r), nil
	}
	rec := httptest.NewRecorder()
	rt.s.ServeHTTP(rec, r)
	res := rec.Result()
	res.Request = r
	return res, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body []byte
	if r.Body != nil {
		body, _ = io.ReadAll(io.LimitReader(r.Body, 8<<20))
	}
	defer func() {
		if p := recover(); p != nil {
			writeJSON(w, 500, map[string]string{"error": "internal"})
			fmt.Println("demo: panic", r.Method, r.URL.Path, p)
		}
	}()
	q := req{Method: r.Method, Path: r.URL.Path, Query: r.URL.Query(), Body: body, ctx: r.Context()}
	if strings.HasPrefix(q.Path, "/api/plugins/english/") && s.english != nil {
		status, out := s.english.Call(r.Context(), r.Method, strings.TrimPrefix(q.Path, "/api/plugins/english")+rawQuery(r), body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write(out)
		return
	}
	status, out := s.routeLocked(q)
	switch v := out.(type) {
	case nil:
		if status == 404 {
			writeJSON(w, 404, map[string]string{"error": "not found"})
		} else {
			w.WriteHeader(status)
		}
	case raw:
		w.Header().Set("Content-Type", v.Type)
		w.WriteHeader(status)
		_, _ = w.Write(v.Data)
	default:
		writeJSON(w, status, v)
	}
}

// routeLocked answers q under s.mu, unlocked however the route ends.
func (s *Server) routeLocked(q req) (int, any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	status, out, changed := s.route(q)
	if changed {
		s.changedLocked()
	}
	if status == 404 && out == nil {
		s.missing[q.Method+" "+q.Path] = true
		fmt.Println("demo: no route", q.Method, q.Path)
	}
	return status, out
}

func rawQuery(r *http.Request) string {
	if r.URL.RawQuery == "" {
		return ""
	}
	return "?" + r.URL.RawQuery
}

type raw struct {
	Type string
	Data []byte
}

type req struct {
	Method, Path string
	Query        map[string][]string
	Body         []byte
	ctx          context.Context
}

func (q req) q(name string) string {
	if v := q.Query[name]; len(v) > 0 {
		return v[0]
	}
	return ""
}

func (q req) decode(v any) bool { return json.Unmarshal(q.Body, v) == nil }

func writeJSON(w http.ResponseWriter, status int, v any) {
	data, _ := json.Marshal(v)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}
