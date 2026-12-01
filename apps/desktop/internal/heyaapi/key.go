package heyaapi

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// ErrInvalidKey is a key that is not a P-256 private key or a 65-byte X9.63
// public point.
var ErrInvalidKey = errors.New("heyaapi: invalid device key")

// GenerateKey makes the software P-256 key this device signs with.
func GenerateKey() (*ecdsa.PrivateKey, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("heyaapi: generate device key: %w", err)
	}
	return key, nil
}

// MarshalPrivateKey writes the key as PKCS DER, the form the credential
// store keeps.
func MarshalPrivateKey(key *ecdsa.PrivateKey) ([]byte, error) {
	if key == nil || key.Curve != elliptic.P256() {
		return nil, ErrInvalidKey
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidKey, err)
	}
	return der, nil
}

// ParsePrivateKey reads the PKCS DER MarshalPrivateKey wrote.
func ParsePrivateKey(der []byte) (*ecdsa.PrivateKey, error) {
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, fmt.Errorf("%w: not a PKCS#8 private key", ErrInvalidKey)
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, fmt.Errorf("%w: not a P-256 key", ErrInvalidKey)
	}
	return key, nil
}

// PublicKeyX963 returns the 65-byte X9.63 uncompressed point, 0x04 || x || y.
func PublicKeyX963(pub *ecdsa.PublicKey) ([]byte, error) {
	if pub == nil || pub.Curve != elliptic.P256() {
		return nil, ErrInvalidKey
	}
	converted, err := pub.ECDH()
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidKey, err)
	}
	return converted.Bytes(), nil
}

// PublicKeyBase64 is the X9.63 point in standard base64, the form
// POST /api/pair and the fingerprint take.
func PublicKeyBase64(pub *ecdsa.PublicKey) (string, error) {
	bytes, err := PublicKeyX963(pub)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(bytes), nil
}

// Fingerprint is the device fingerprint both sides show: the first 10 bytes
// of SHA-256 over the 65-byte public key, upper-case hex, a '-' after every 4
// digits, e.g. 3F2A-9C10-77B4-0E21-A5D3.
func Fingerprint(pub *ecdsa.PublicKey) (string, error) {
	bytes, err := PublicKeyX963(pub)
	if err != nil {
		return "", err
	}
	return FingerprintBytes(bytes), nil
}

// FingerprintBytes hashes the 65-byte X9.63 point. The caller has already
// checked its shape.
func FingerprintBytes(x963 []byte) string {
	sum := sha256.Sum256(x963)
	hexText := strings.ToUpper(hex.EncodeToString(sum[:10]))
	var groups []string
	for i := 0; i < len(hexText); i += 4 {
		groups = append(groups, hexText[i:i+4])
	}
	return strings.Join(groups, "-")
}
