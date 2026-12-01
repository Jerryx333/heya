//go:build darwin || linux

package appstate

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

func TestLocalSocketAdoptionAndRetention(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "heya-adopt-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "app.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	id := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	var wrong atomic.Bool
	var unixSigned, tcpSigned atomic.Int32
	me := heyaapi.MeResponse{DeviceID: "fixture", Status: "active", LocalSocket: path, LocalInstance: id}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/local/instance" {
			if r.Header.Get(heyaapi.HeaderSignature) != "" {
				t.Error("signed identity probe")
			}
			instance := id
			if wrong.Load() {
				instance = base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"instance": instance})
			return
		}
		unixSigned.Add(1)
		_ = json.NewEncoder(w).Encode(me)
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()

	tcp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tcpSigned.Add(1)
		_ = json.NewEncoder(w).Encode(me)
	}))
	defer tcp.Close()
	key, err := heyaapi.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	store := heyaapi.NewMemoryStore()
	if err := store.Save(heyaapi.Credentials{URL: tcp.URL, DeviceID: "fixture", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{Store: store})
	cred, _ := store.Load()
	state.api, err = state.clientFor(cred)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	old := state.api
	advertisement, err := old.Me(ctx)
	if err != nil {
		t.Fatal(err)
	}
	wrong.Store(true)
	if state.learnLocalSocket(ctx, old, advertisement) {
		t.Fatal("wrong instance was adopted")
	}
	cred, _ = store.Load()
	if cred.Socket != "" || unixSigned.Load() != 0 {
		t.Fatal("wrong instance was saved or received a signed request")
	}
	wrong.Store(false)
	if !state.learnLocalSocket(ctx, old, advertisement) || state.api == old {
		t.Fatal("valid advertisement did not replace the client")
	}
	cred, _ = store.Load()
	if cred.Socket != path || cred.Instance != id {
		t.Fatal("binding was not saved")
	}
	wrong.Store(true)
	if _, err := state.api.Me(ctx); err == nil || unixSigned.Load() != 0 || tcpSigned.Load() != 1 {
		t.Fatal("bound client sent a request after a failed check")
	}
	cred, _ = store.Load()
	if cred.Socket != path || cred.Instance != id {
		t.Fatal("failed check removed the binding")
	}
	wrong.Store(false)
	if _, err := state.api.Me(ctx); err != nil || unixSigned.Load() != 1 {
		t.Fatal("bound client did not recover")
	}
}

func TestLocalOnlyPairingMessage(t *testing.T) {
	err := &heyaapi.Error{Status: 403, Code: "local-only"}
	if got := localized(keepError("describePairing", err)); got != "请从本机的 Heya 配对，或更新 Heya" {
		t.Fatalf("unexpected pairing message %q", got)
	}
}

func TestPairingWithSocketVerifiesBeforeSendingCode(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "heya-pair-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "app.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	instance := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	wrong := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
	var claims, tcpRequests atomic.Int32
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/local/instance":
			if r.Header.Get(heyaapi.HeaderSignature) != "" {
				t.Error("signed instance probe")
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"instance": instance})
		case "/api/pair":
			if r.Header.Get(heyaapi.HeaderSignature) == "" {
				t.Error("unsigned pairing")
			}
			claims.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{"deviceId": "fixture", "fingerprint": "fixture", "status": "pending"})
		default:
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "pending"})
		}
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	tcp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tcpRequests.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]string{"deviceId": "fixture", "fingerprint": "fixture", "status": "pending"})
	}))
	defer tcp.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for _, tc := range []struct {
		name, socket, instance string
		success                bool
	}{{"wrong instance", path, wrong, false}, {"verified", path, instance, true}, {"old string", "", "", true}} {
		t.Run(tc.name, func(t *testing.T) {
			pairCtx, stop := context.WithCancel(ctx)
			defer stop()
			store := heyaapi.NewMemoryStore()
			state := New(Deps{Store: store})
			payload := map[string]any{"url": tcp.URL, "code": "fixture", "exp": time.Now().Add(time.Minute).UnixMilli()}
			if tc.socket != "" {
				payload["socket"], payload["instance"] = tc.socket, tc.instance
			}
			raw, err := json.Marshal(payload)
			if err != nil {
				t.Fatal(err)
			}
			pairing := "heyaapp:1:" + base64.RawURLEncoding.EncodeToString(raw)
			err = state.Pair(pairCtx, pairing, "fixture")
			cred, loadErr := store.Load()
			if !tc.success {
				if err == nil || loadErr == nil || claims.Load() != 0 || tcpRequests.Load() != 0 {
					t.Fatal("pairing reached an unverified peer or stored credentials")
				}
				return
			}
			if err != nil || loadErr != nil || cred.Socket != tc.socket || cred.Instance != tc.instance {
				t.Fatal("pairing did not store the expected credentials")
			}
		})
	}
	if claims.Load() != 1 || tcpRequests.Load() < 1 {
		t.Fatal("verified and old pairing did not use their designated transports")
	}
}

func TestSSHForwardedMeKeepsTCPWhenLocalSocketIsUnverified(t *testing.T) {
	for _, scenario := range []string{"missing socket", "different instance"} {
		t.Run(scenario, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "heya-ssh-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			path := filepath.Join(dir, "app.sock")
			remoteID := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
			var probes, tcpRequests atomic.Int32
			if scenario == "different instance" {
				listener, err := net.Listen("unix", path)
				if err != nil {
					t.Fatal(err)
				}
				local := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Method != http.MethodGet || r.URL.Path != "/api/local/instance" || r.Header.Get(heyaapi.HeaderSignature) != "" {
						t.Error("unverified local instance received a request other than an unsigned probe")
					}
					probes.Add(1)
					otherID := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
					_ = json.NewEncoder(w).Encode(map[string]string{"instance": otherID})
				})}
				go func() { _ = local.Serve(listener) }()
				defer local.Close()
			}

			// A loopback TCP server models the remote daemon as seen through ssh -L.
			tcp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/me" || r.Header.Get(heyaapi.HeaderSignature) == "" {
					t.Error("expected a signed TCP /api/me request")
				}
				tcpRequests.Add(1)
				_ = json.NewEncoder(w).Encode(heyaapi.MeResponse{
					DeviceID: "fixture", Status: "active", LocalSocket: path, LocalInstance: remoteID,
				})
			}))
			defer tcp.Close()
			key, err := heyaapi.GenerateKey()
			if err != nil {
				t.Fatal(err)
			}
			der, err := heyaapi.MarshalPrivateKey(key)
			if err != nil {
				t.Fatal(err)
			}
			store := heyaapi.NewMemoryStore()
			before := heyaapi.Credentials{URL: tcp.URL, DeviceID: "fixture", PrivateKey: der}
			if err := store.Save(before); err != nil {
				t.Fatal(err)
			}
			state := New(Deps{Store: store})
			client, err := state.clientFor(before)
			if err != nil {
				t.Fatal(err)
			}
			state.api = client
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			me, err := client.Me(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if state.learnLocalSocket(ctx, client, me) || state.api != client {
				t.Fatal("an unverified advertisement replaced the TCP client")
			}
			if after, err := store.Load(); err != nil || !reflect.DeepEqual(after, before) {
				t.Fatal("an unverified advertisement changed stored credentials")
			}
			if _, err := state.api.Me(ctx); err != nil {
				t.Fatal(err)
			}
			if tcpRequests.Load() != 2 || scenario == "different instance" && probes.Load() != 1 {
				t.Fatal("expected both signed requests over TCP and only an unsigned probe on the existing socket")
			}
		})
	}
}
