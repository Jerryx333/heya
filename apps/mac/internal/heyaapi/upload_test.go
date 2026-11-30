package heyaapi

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A file is streamed with the digest signed up front: the server sees the
// exact bytes it verified, the name rides in the signed query, and a retry
// reads the file again.
func TestUploadFileStreamsSignedBytesWithName(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("heya"), 300_000) // larger than one read
	path := filepath.Join(t.TempDir(), "notes 2026.md")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdef0123456789abcdef"
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		calls++
		if r.URL.Path != "/api/attachments" || r.URL.Query().Get("name") != "notes 2026.md" || r.ContentLength != int64(len(data)) || !bytes.Equal(body, data) {
			t.Errorf("upload %s %q %d", r.URL.Path, r.URL.Query().Get("name"), r.ContentLength)
		}
		if calls == 1 {
			w.WriteHeader(503)
			fmt.Fprint(w, `{"error":"busy"}`)
			return
		}
		w.WriteHeader(201)
		fmt.Fprintf(w, `{"id":%q,"mime":"application/octet-stream","size":%d,"kind":"file","name":"notes 2026.md"}`, id, len(data))
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	client.Sleep = func(context.Context, time.Duration) error { return nil }
	got, err := client.UploadFile(context.Background(), path, "notes 2026.md")
	if err != nil || got.ID != id || got.Kind != "file" || calls != 2 {
		t.Fatal(got, err, calls)
	}
	if _, err := client.UploadFile(context.Background(), filepath.Join(t.TempDir(), "missing"), "x"); err == nil {
		t.Fatal("missing file uploaded")
	}
}

// An upload is not cut off by the 30 s limit of ordinary requests.
func TestUploadIgnoresTheRequestTimeout(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		time.Sleep(300 * time.Millisecond)
		w.WriteHeader(201)
		fmt.Fprint(w, `{"id":"0123456789abcdef0123456789abcdef","mime":"application/octet-stream","size":3,"kind":"file","name":"a"}`)
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	client.HTTP.Timeout = 50 * time.Millisecond
	if _, err := client.UploadBytes(context.Background(), "a", []byte("abc")); err != nil {
		t.Fatal(err)
	}
}
