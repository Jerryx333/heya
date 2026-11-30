package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestParserFrames(t *testing.T) {
	parser := NewParser()
	items := parser.Feed([]byte(": ping\nid: 12\nevent: event\ndata: {\"a\":1}\ndata: {\"b\":2}\n\n"))
	if len(items) != 2 {
		t.Fatalf("%d items: %+v", len(items), items)
	}
	if items[0].Frame != nil || items[0].Comment != "ping" {
		t.Errorf("comment %+v", items[0])
	}
	frame := items[1].Frame
	if frame == nil {
		t.Fatalf("second item is not a frame: %+v", items[1])
	}
	if !frame.HasID || frame.ID != "12" || frame.Event != "event" {
		t.Errorf("frame %+v", frame)
	}
	if frame.Data != "{\"a\":1}\n{\"b\":2}" {
		t.Errorf("data %q", frame.Data)
	}
}

func TestParserNoIDCRLFAndChunks(t *testing.T) {
	parser := NewParser()
	var items []SSEItem
	for _, chunk := range []string{"event: hel", "lo\r\ndata: {\"water", "mark\":3}\r\n\r\n"} {
		items = append(items, parser.Feed([]byte(chunk))...)
	}
	if len(items) != 1 || items[0].Frame == nil {
		t.Fatalf("items %+v", items)
	}
	frame := items[0].Frame
	if frame.HasID || frame.ID != "" || frame.Event != "hello" || frame.Data != `{"watermark":3}` {
		t.Errorf("frame %+v", frame)
	}
}

func TestParserDropsBlocksWithoutData(t *testing.T) {
	parser := NewParser()
	if items := parser.Feed([]byte("event: hello\n\n")); len(items) != 0 {
		t.Errorf("items %+v, want none", items)
	}
	if items := parser.Feed([]byte("event: hello\ndata: {}\n")); len(items) != 0 {
		t.Errorf("items %+v before the blank line", items)
	}
	items := parser.Feed([]byte("\n"))
	if len(items) != 1 || items[0].Frame == nil || items[0].Frame.Data != "{}" {
		t.Errorf("items %+v", items)
	}
}

func TestStreamReconnectsWithLastEventIDAndReset(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var lastEventIDs []string
	connection := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/status" {
			io.WriteString(w, `{ "apiMajor": 1 }`)
			return
		}
		verifyRequest(t, r, &key.PublicKey)
		mu.Lock()
		connection++
		number := connection
		lastEventIDs = append(lastEventIDs, r.Header.Get("Last-Event-ID"))
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		switch number {
		case 1:
			io.WriteString(w, "event: hello\ndata: {\"watermark\":5,\"oldest\":1,\"serverTime\":1}\n\n")
			io.WriteString(w, "id: 5\nevent: event\ndata: {\"id\":5,\"kind\":\"in\",\"text\":\"five\",\"createdAt\":5}\n\n")
		case 2:
			io.WriteString(w, "event: hello\ndata: {\"watermark\":5,\"oldest\":1,\"serverTime\":1}\n\n")
			io.WriteString(w, "event: reset\ndata: {}\n\n")
		default:
			io.WriteString(w, "event: hello\ndata: {}\n\n")
			io.WriteString(w, "id: 6\nevent: event\ndata: {\"id\":6,\"kind\":\"in\",\"text\":\"six\",\"createdAt\":6}\n\n")
		}
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	var sleeps int32
	client.Sleep = func(context.Context, time.Duration) error {
		atomic.AddInt32(&sleeps, 1)
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events := make(chan StreamEvent, 8)
	resets := make(chan struct{}, 4)
	done := make(chan error, 1)
	go func() {
		done <- client.Events(ctx, EventHandlers{
			Event: func(event StreamEvent) { events <- event },
			Reset: func() { resets <- struct{}{} },
		})
	}()

	want := []int64{5, 6}
	for _, id := range want {
		select {
		case event := <-events:
			if event.ID != id {
				t.Errorf("event %+v, want id %d", event, id)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("no event %d", id)
		}
		if id == 5 {
			select {
			case <-resets:
			case <-time.After(2 * time.Second):
				t.Fatal("no reset")
			}
		}
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("Events returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Events did not return after cancel")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(lastEventIDs) < 3 {
		t.Fatalf("connections %v", lastEventIDs)
	}
	afterReset := ""
	if runtime.GOOS == "windows" {
		afterReset = "5"
	}
	if want := []string{"", "5", afterReset}; !slices.Equal(lastEventIDs[:3], want) {
		t.Errorf("Last-Event-ID %q, want %q", lastEventIDs[:3], want)
	}
}

func TestStreamBackoff(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/status" {
			io.WriteString(w, `{ "apiMajor": 1 }`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		io.WriteString(w, "event: hello\ndata: {}\n\n")
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	var waits []time.Duration
	client.Sleep = func(_ context.Context, wait time.Duration) error {
		waits = append(waits, wait)
		if len(waits) == 7 {
			return context.Canceled
		}
		return nil
	}
	err = client.Events(context.Background(), EventHandlers{})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("Events returned %v", err)
	}
	want := []time.Duration{1, 2, 4, 8, 16, 30, 30}
	for i := range want {
		want[i] *= time.Second
	}
	if len(waits) != len(want) {
		t.Fatalf("waits %v", waits)
	}
	for i := range want {
		if waits[i] != want[i] {
			t.Errorf("wait %d is %v, want %v", i, waits[i], want[i])
		}
	}
}

func TestStreamCancellationEndsTheGoroutine(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	hello := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/status" {
			io.WriteString(w, `{ "apiMajor": 1 }`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		io.WriteString(w, "event: hello\ndata: {}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- client.Events(ctx, EventHandlers{
			Frame: func(frame StreamFrame) {
				if frame.Name == "hello" {
					select {
					case hello <- struct{}{}:
					default:
					}
				}
			},
		})
	}()
	select {
	case <-hello:
	case <-time.After(2 * time.Second):
		t.Fatal("no hello")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("Events returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Events did not return after cancel")
	}
}

func TestStreamStopsOnRevoked(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/status" {
			io.WriteString(w, `{ "apiMajor": 1 }`)
			return
		}
		attempts++
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"error":"revoked"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	client.Sleep = func(context.Context, time.Duration) error {
		t.Error("slept after a fatal status")
		return nil
	}
	err = client.Events(context.Background(), EventHandlers{})
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 403 || failure.Code != "revoked" {
		t.Errorf("error %v", err)
	}
	if attempts != 1 {
		t.Errorf("%d attempts, want 1", attempts)
	}
}

func TestWindowsStreamResumesIdleStreamAndReplaysMessage(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	id, err := NewClientID()
	if err != nil {
		t.Fatal(err)
	}
	var opens, posts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/status":
			io.WriteString(w, `{"apiMajor":1}`)
		case "/api/messages":
			var body struct{ ClientID string }
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ClientID != id {
				t.Errorf("message client ID: %q, err %v", body.ClientID, err)
			}
			posts.Add(1)
			io.WriteString(w, `{"requestId":"request-1"}`)
		case "/api/events":
			w.Header().Set("Content-Type", "text/event-stream")
			switch opens.Add(1) {
			case 1:
				io.WriteString(w, "event: hello\ndata: {\"watermark\":0}\n\n")
			case 2:
				if cursor := r.Header.Get("Last-Event-ID"); cursor != "0" {
					t.Errorf("empty history cursor = %q, want 0", cursor)
					return
				}
				io.WriteString(w, "event: hello\ndata: {\"watermark\":4}\n\nevent: reset\ndata: {}\n\n")
			case 3:
				if cursor := r.Header.Get("Last-Event-ID"); cursor != "4" || posts.Load() != 1 {
					t.Errorf("cursor after reset = %q, posts = %d", cursor, posts.Load())
					return
				}
				fmt.Fprintf(w, "event: hello\ndata: {\"watermark\":5}\n\nid: 5\nevent: event\ndata: {\"id\":5,\"kind\":\"in\",\"clientId\":%q}\n\n", id)
			default:
				t.Error("extra stream opened")
			}
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var waits []time.Duration
	client.Sleep = func(ctx context.Context, wait time.Duration) error {
		waits = append(waits, wait)
		if len(waits) == 2 {
			_, err := client.SendMessage(ctx, id, "queued during reconnect")
			return err
		}
		if len(waits) > 2 {
			return context.Canceled
		}
		return nil
	}
	var got string
	err = client.events(ctx, EventHandlers{
		Event: func(event StreamEvent) {
			got = event.Event.ClientID
			cancel()
		},
	}, true)
	if !errors.Is(err, context.Canceled) || got != id || !slices.Equal(waits, []time.Duration{time.Second, 2 * time.Second}) {
		t.Fatalf("received client ID %q, waits %v, error %v", got, waits, err)
	}
}
