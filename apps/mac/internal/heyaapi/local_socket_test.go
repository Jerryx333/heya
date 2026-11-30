//go:build darwin || linux

package heyaapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func shortSocket(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "heya-socket-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "app.sock")
}

func unixHTTP(t *testing.T, path string, handler http.HandlerFunc) *http.Server {
	t.Helper()
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: handler}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })
	return server
}

func TestLocalSocketChecksEveryConnection(t *testing.T) {
	path := shortSocket(t)
	instance := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	var signed atomic.Int32
	serve := func(identity string) *http.Server {
		return unixHTTP(t, path, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/local/instance":
				if r.Header.Get(HeaderSignature) != "" {
					t.Error("identity probe carried a signature")
				}
				_ = json.NewEncoder(w).Encode(map[string]string{"instance": identity})
				return
			}
			if r.Header.Get(HeaderSignature) == "" || r.Host != "127.0.0.1:1" {
				t.Error("missing signature or original Host")
			}
			signed.Add(1)
			switch r.URL.Path {
			case "/api/status":
				fmt.Fprint(w, `{"apiMajor":1}`)
			case "/api/me":
				fmt.Fprint(w, `{"deviceId":"fixture","status":"active"}`)
			case "/api/events":
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "event: hello\ndata: {}\n\n")
				w.(http.Flusher).Flush()
				<-r.Context().Done()
			case "/api/attachments":
				w.WriteHeader(http.StatusCreated)
				fmt.Fprintf(w, `{"id":"%s","mime":"image/png","size":1}`, strings.Repeat("a", 32))
			}
		})
	}
	original := serve(instance)
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:1", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	if err := client.UseLocalSocket(path, instance); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := client.Me(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := client.UploadAttachment(ctx, "image/png", []byte{1}); err != nil {
		t.Fatal(err)
	}
	if client.StreamHTTP.Timeout != 0 {
		t.Fatal("stream has a total timeout")
	}
	streamCtx, streamCancel := context.WithCancel(ctx)
	defer streamCancel()
	var frame bool
	_ = client.Events(streamCtx, EventHandlers{Frame: func(StreamFrame) { frame = true; streamCancel() }})
	if !frame || signed.Load() != 4 {
		t.Fatal("ordinary request, upload and stream did not use the verified socket")
	}
	_ = original.Close()
	if _, err := client.Me(ctx); err == nil || !strings.Contains(err.Error(), "no such file") {
		t.Fatal("bound client should return the missing socket error")
	}
	refused, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	refused.SetUnlinkOnClose(false)
	_ = refused.Close()
	if _, err := client.Me(ctx); err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatal("bound client should return the refused socket error")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	stale := serve(base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32))))
	if _, err := client.Me(ctx); err == nil || !strings.Contains(err.Error(), "instance mismatch") || signed.Load() != 4 {
		t.Fatal("replacement received a signed request or bypassed the instance check")
	}
	_ = stale.Close()
	serve(instance)
	if _, err := client.Me(ctx); err != nil || signed.Load() != 5 {
		t.Fatal("original instance did not recover")
	}
}

func TestLocalSocketRejectsWrongUIDAndDirectory(t *testing.T) {
	path := shortSocket(t)
	unixHTTP(t, path, func(http.ResponseWriter, *http.Request) { t.Error("unverified peer received HTTP") })
	dial := localDialer{"http://127.0.0.1:1", path, base64.RawURLEncoding.EncodeToString(make([]byte, 32)),
		func(*net.UnixConn) (uint32, error) { return uint32(os.Getuid()) + 1, nil }}
	if _, err := dial.dial(context.Background(), "", ""); err == nil || !strings.Contains(err.Error(), "UID mismatch") {
		t.Fatal("peer UID mismatch was not rejected")
	}
	if err := os.Chmod(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := dial.dial(context.Background(), "", ""); err == nil || !strings.Contains(err.Error(), "unsafe local socket directory") {
		t.Fatal("unsafe directory was not rejected")
	}
}

func TestLocalSocketRejectsDirectoryReplacementDuringDial(t *testing.T) {
	path := shortSocket(t)
	parent := filepath.Dir(path)
	original := parent + "-original"
	t.Cleanup(func() { _ = os.RemoveAll(original) })
	unixHTTP(t, path, func(http.ResponseWriter, *http.Request) {
		t.Error("peer received HTTP before the parent directory was verified")
	})
	dial := localDialer{"http://127.0.0.1:1", path, base64.RawURLEncoding.EncodeToString(make([]byte, 32)),
		func(conn *net.UnixConn) (uint32, error) {
			if err := os.Rename(parent, original); err != nil {
				return 0, err
			}
			if err := os.Mkdir(parent, 0700); err != nil {
				return 0, err
			}
			return localPeerUID(conn)
		}}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, err := dial.dial(ctx, "", "")
	if conn != nil {
		_ = conn.Close()
	}
	if err == nil || !strings.Contains(err.Error(), "directory changed during dial") {
		t.Fatalf("expected directory replacement rejection, got %v", err)
	}
}

//  复核 N1: the path exists here, its directory is the user's own 0700 one and the
// peer is this user, yet the socket belongs to another heya (the same path on a Mac reached
// through ssh -L, or a second HEYA_HOME). Only the instance tells them apart: refused, and
// nothing but the unsigned identity probe reaches that heya.
func TestLocalSocketRejectsAnotherHeyasInstanceDespiteOwnerAndUID(t *testing.T) {
	path := shortSocket(t)
	if info, err := os.Lstat(filepath.Dir(path)); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("fixture directory is not the user's 0700 one: %v %v", info, err)
	}
	ours := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("a", 32)))
	theirs := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("b", 32)))
	var probes, others atomic.Int32
	unixHTTP(t, path, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/local/instance" && r.Header.Get(HeaderSignature) == "" {
			probes.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{"instance": theirs})
			return
		}
		others.Add(1)
	})
	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	uid, err := localPeerUID(conn.(*net.UnixConn))
	_ = conn.Close()
	if err != nil || uid != uint32(os.Getuid()) {
		t.Fatalf("peer uid %d %v, want this user", uid, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := VerifyLocalSocket(ctx, "http://127.0.0.1:1", path, ours); err == nil || !strings.Contains(err.Error(), "instance mismatch") {
		t.Fatalf("another heya's instance accepted: %v", err)
	}
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:1", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	if err := client.UseLocalSocket(path, ours); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:1/api/me", nil)
	req.Header.Set(HeaderSignature, "signed")
	if resp, err := client.HTTP.Do(req); err == nil {
		_ = resp.Body.Close()
		t.Fatal("a signed request went to another heya")
	}
	if probes.Load() < 2 || others.Load() != 0 {
		t.Fatalf("probes %d, other requests %d", probes.Load(), others.Load())
	}
}
