package heyaapi

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/relay"
)

func testRelayInfo(t *testing.T) RelayInfo {
	k, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pub := k.PublicKey().Bytes()
	return RelayInfo{URL: "wss://relay.example", Account: "AAAAAAAAAAAAAAAAAAAAAA", Host: relay.HostID(pub), Key: base64.StdEncoding.EncodeToString(pub), Token: strings.Repeat("t", 43)}
}

func TestRelayInfoValidAndRedacted(t *testing.T) {
	info := testRelayInfo(t)
	if !info.Valid() {
		t.Fatal("valid info rejected")
	}
	if strings.Contains(info.String(), info.Token) {
		t.Fatal("token printed")
	}
	bad := info
	bad.Host = "BBBBBBBBBBBBBBBBBBBBBB"
	if bad.Valid() {
		t.Fatal("host not matching key accepted")
	}
}

func TestPairingCarriesRelay(t *testing.T) {
	info := testRelayInfo(t)
	exp := time.Now().Add(time.Minute).UnixMilli()
	for _, tc := range []struct {
		relay any
		want  bool
	}{{info, true}, {map[string]string{"url": "wss://x"}, false}, {nil, false}} {
		body := map[string]any{"url": "https://heya.example", "code": "abc", "exp": exp}
		if tc.relay != nil {
			body["relay"] = tc.relay
		}
		raw, _ := json.Marshal(body)
		p, err := ParsePairing(PairingPrefix+PairingVersion+":"+base64.RawURLEncoding.EncodeToString(raw), time.Now())
		if err != nil {
			t.Fatal(err)
		}
		if (p.Relay != nil) != tc.want {
			t.Fatalf("relay %v: got %v", tc.relay, p.Relay)
		}
	}
}

func TestRelayEndpoint(t *testing.T) {
	info := testRelayInfo(t)
	found := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/relay" || r.Header.Get("X-Heya-Signature") == "" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if !found {
			w.WriteHeader(404)
			w.Write([]byte(`{"error":"not-found"}`))
			return
		}
		json.NewEncoder(w).Encode(info)
	}))
	defer srv.Close()
	key, _ := GenerateKey()
	signer := NewSigner(key)
	signer.DeviceID = "dev"
	c, err := NewClient(srv.URL, signer)
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.Relay(context.Background())
	if err != nil || got == nil || *got != info {
		t.Fatalf("relay: %v %v", got, err)
	}
	found = false
	if got, err := c.Relay(context.Background()); err != nil || got != nil {
		t.Fatalf("404: %v %v", got, err)
	}
}
