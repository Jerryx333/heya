package heyaapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func pairingString(t *testing.T, payload map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return PairingPrefix + PairingVersion + ":" + base64.RawURLEncoding.EncodeToString(raw)
}

func TestParsePairing(t *testing.T) {
	now := time.UnixMilli(1_792_690_000_000)
	expiry := now.Add(5 * time.Minute).UnixMilli()
	raw := pairingString(t, map[string]any{
		"url":  "http://127.0.0.1:8790",
		"code": "abcDEF012_-",
		"exp":  expiry,
		"access": map[string]string{
			"id":     "client-id.access",
			"secret": "client-secret-value",
		},
	})
	parsed, err := ParsePairing(raw, now)
	if err != nil {
		t.Fatalf("ParsePairing: %v", err)
	}
	if parsed.URL != "http://127.0.0.1:8790" || parsed.Code != "abcDEF012_-" {
		t.Errorf("parsed %+v", parsed)
	}
	if !parsed.ExpiresAt.Equal(time.UnixMilli(expiry)) {
		t.Errorf("expires %v, want %v", parsed.ExpiresAt, time.UnixMilli(expiry))
	}
	if parsed.Access == nil || parsed.Access.ID != "client-id.access" || parsed.Access.Secret != "client-secret-value" {
		t.Errorf("access %+v", parsed.Access)
	}
}

func TestParsePairingWithoutAccessAndTrailingSlash(t *testing.T) {
	now := time.UnixMilli(1_792_690_000_000)
	raw := pairingString(t, map[string]any{
		"url":  "https://heya.example.com/",
		"code": "code",
		"exp":  now.Add(time.Minute).UnixMilli(),
	})
	parsed, err := ParsePairing("  "+raw+"\n", now)
	if err != nil {
		t.Fatalf("ParsePairing: %v", err)
	}
	if parsed.URL != "https://heya.example.com" || parsed.Access != nil {
		t.Errorf("parsed %+v", parsed)
	}
}

func TestParsePairingRejectsBadInput(t *testing.T) {
	now := time.UnixMilli(1_792_690_000_000)
	future := now.Add(time.Minute).UnixMilli()
	valid := pairingString(t, map[string]any{"url": "http://127.0.0.1:8790", "code": "code", "exp": future})
	encoded := strings.TrimPrefix(valid, PairingPrefix+PairingVersion+":")

	cases := []struct {
		name string
		raw  string
		want error
	}{
		{name: "empty", raw: "", want: ErrPairingMalformed},
		{name: "wrong scheme", raw: "https://example.com", want: ErrPairingMalformed},
		{name: "unsupported version", raw: "heyaapp:2:" + encoded, want: ErrPairingVersion},
		{name: "bad base64", raw: "heyaapp:1:!!!!", want: ErrPairingMalformed},
		{name: "bad json", raw: "heyaapp:1:" + base64.RawURLEncoding.EncodeToString([]byte("nope")), want: ErrPairingMalformed},
		{name: "missing code", raw: pairingString(t, map[string]any{"url": "http://127.0.0.1:8790", "exp": future}), want: ErrPairingMalformed},
		{name: "bad exp", raw: pairingString(t, map[string]any{"url": "http://127.0.0.1:8790", "code": "code", "exp": "soon"}), want: ErrPairingMalformed},
		{name: "bad address", raw: pairingString(t, map[string]any{"url": "http://127.0.0.1:8790/path", "code": "code", "exp": future}), want: ErrPairingAddress},
		{name: "ftp address", raw: pairingString(t, map[string]any{"url": "ftp://127.0.0.1", "code": "code", "exp": future}), want: ErrPairingAddress},
		{name: "bad access", raw: pairingString(t, map[string]any{"url": "http://127.0.0.1:8790", "code": "code", "exp": future, "access": map[string]string{"id": "", "secret": "x"}}), want: ErrPairingMalformed},
		{name: "expired", raw: pairingString(t, map[string]any{"url": "http://127.0.0.1:8790", "code": "code", "exp": now.UnixMilli()}), want: ErrPairingExpired},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParsePairing(tc.raw, now)
			if !errors.Is(err, tc.want) {
				t.Fatalf("error %v, want %v", err, tc.want)
			}
		})
	}
}

func TestPairingDoesNotPrintSecrets(t *testing.T) {
	now := time.UnixMilli(1_792_690_000_000)
	raw := pairingString(t, map[string]any{
		"url":    "http://127.0.0.1:8790",
		"code":   "pairing-code-value",
		"exp":    now.Add(time.Minute).UnixMilli(),
		"access": map[string]string{"id": "access-id", "secret": "access-secret"},
	})
	parsed, err := ParsePairing(raw, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{parsed.String(), parsed.Access.String()} {
		if strings.Contains(text, "pairing-code-value") || strings.Contains(text, "access-secret") {
			t.Errorf("%q prints a secret", text)
		}
	}
	_, err = ParsePairing(raw, now.Add(2*time.Minute))
	if err == nil || strings.Contains(err.Error(), "pairing-code-value") {
		t.Errorf("expired error %v prints the code", err)
	}
}
