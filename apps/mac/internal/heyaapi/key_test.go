package heyaapi

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"encoding/base64"
	"errors"
	"math/big"
	"testing"
)

// The public key of the private scalar 1, the P-256 generator point. The
// fingerprint below was computed independently by the server's auth.ts.
const generatorPublicKey = "BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU="

const generatorFingerprint = "698B-EA63-DC44-A344-663F"

func generatorKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	x, y := elliptic.P256().ScalarBaseMult(new(big.Int).SetInt64(1).Bytes())
	return &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, D: big.NewInt(1)}
}

func TestFingerprintKnownValue(t *testing.T) {
	key := generatorKey(t)
	publicKey, err := PublicKeyBase64(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if publicKey != generatorPublicKey {
		t.Fatalf("public key %s, want %s", publicKey, generatorPublicKey)
	}
	got, err := Fingerprint(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if got != generatorFingerprint {
		t.Errorf("fingerprint %s, want %s", got, generatorFingerprint)
	}
	if raw, err := base64.StdEncoding.DecodeString(generatorPublicKey); err != nil || FingerprintBytes(raw) != generatorFingerprint {
		t.Errorf("fingerprint from base64: %v", err)
	}
}

func TestPrivateKeyRoundTrip(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParsePrivateKey(der)
	if err != nil {
		t.Fatal(err)
	}
	if !parsed.Equal(key) {
		t.Error("parsed key differs")
	}
	x963, err := PublicKeyX963(&parsed.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if len(x963) != 65 || x963[0] != 0x04 {
		t.Fatalf("X9.63 key is %d bytes starting with %#x", len(x963), x963[0])
	}
	text, err := PublicKeyBase64(&parsed.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if raw, err := base64.StdEncoding.DecodeString(text); err != nil || !bytes.Equal(raw, x963) {
		t.Errorf("base64 key does not decode to the X9.63 point: %v", err)
	}
}

func TestRejectsInvalidKeys(t *testing.T) {
	if _, err := ParsePrivateKey([]byte("not a key")); !errors.Is(err, ErrInvalidKey) {
		t.Errorf("private key error %v", err)
	}
}
