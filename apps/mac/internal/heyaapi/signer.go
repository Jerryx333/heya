package heyaapi

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	// SignatureVersion is the first line of every signing string.
	SignatureVersion = "heya-app-v1"
	// HeaderDevice carries the device ID; POST /api/pair leaves it out.
	HeaderDevice = "X-Heya-Device"
	// HeaderTimestamp carries milliseconds since 1970.
	HeaderTimestamp = "X-Heya-Timestamp"
	// HeaderNonce carries at least 128 random bits, base64url without padding.
	HeaderNonce = "X-Heya-Nonce"
	// HeaderSignature carries the DER ECDSA signature, standard base64.
	HeaderSignature = "X-Heya-Signature"
	// HeaderAccessID and HeaderAccessSecret are the Cloudflare Access token.
	HeaderAccessID     = "CF-Access-Client-Id"
	HeaderAccessSecret = "CF-Access-Client-Secret"
)

// SigningString is the six lines the device signs. path is the request target
// exactly as on the request line, query string included.
func SigningString(method, path, timestamp, nonce, bodySHA256 string) string {
	return strings.Join([]string{SignatureVersion, strings.ToUpper(method), path, timestamp, nonce, bodySHA256}, "\n")
}

// BodySHA256 is the lower-case hex SHA-256 of the raw body; for no body, of
// the empty string.
func BodySHA256(body []byte) string {
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}

// NewNonce makes 24 random bytes as 32 base64url characters, 192 bits, within
// the contract's 16–64 characters and at least 128 bits.
func NewNonce(source io.Reader) (string, error) {
	if source == nil {
		source = rand.Reader
	}
	bytes := make([]byte, 24)
	if _, err := io.ReadFull(source, bytes); err != nil {
		return "", fmt.Errorf("heyaapi: make nonce: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(bytes), nil
}

// Signer signs requests with this device's key. DeviceID is empty only for
// POST /api/pair, which is signed with the new key before the device exists.
type Signer struct {
	Key      *ecdsa.PrivateKey
	DeviceID string
	Access   *AccessToken
	// Now and Rand are replaceable in tests; nil means time.Now and crypto/rand.
	Now  func() time.Time
	Rand io.Reader
}

// NewSigner returns a signer for key, with the clock and randomness of the
// process.
func NewSigner(key *ecdsa.PrivateKey) *Signer {
	return &Signer{Key: key, Now: time.Now, Rand: rand.Reader}
}

// String never prints the private key or the Access token.
func (s *Signer) String() string {
	if s == nil {
		return "Signer(<nil>)"
	}
	return fmt.Sprintf("Signer(device=%s, key=<redacted>)", s.DeviceID)
}

// GoString never prints the private key or the Access token.
func (s *Signer) GoString() string { return s.String() }

// Headers returns the four X-Heya-* headers, plus the Access headers when the
// pairing brought a token. Every attempt needs fresh headers: the server
// rejects a nonce it has seen.
func (s *Signer) Headers(method, path string, body []byte) (http.Header, error) {
	return s.HeadersFor(method, path, BodySHA256(body))
}

// HeadersFor signs with a body digest computed beforehand, for a streamed body.
func (s *Signer) HeadersFor(method, path, bodySHA256 string) (http.Header, error) {
	if s == nil || s.Key == nil {
		return nil, ErrInvalidKey
	}
	now := time.Now
	if s.Now != nil {
		now = s.Now
	}
	random := s.Rand
	if random == nil {
		random = rand.Reader
	}
	timestamp := fmt.Sprintf("%d", now().UnixMilli())
	nonce, err := NewNonce(random)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256([]byte(SigningString(method, path, timestamp, nonce, bodySHA256)))
	signature, err := ecdsa.SignASN1(random, s.Key, digest[:])
	if err != nil {
		return nil, fmt.Errorf("heyaapi: sign request: %w", err)
	}
	headers := http.Header{}
	headers.Set(HeaderTimestamp, timestamp)
	headers.Set(HeaderNonce, nonce)
	headers.Set(HeaderSignature, base64.StdEncoding.EncodeToString(signature))
	if s.DeviceID != "" {
		headers.Set(HeaderDevice, s.DeviceID)
	}
	if s.Access != nil {
		headers.Set(HeaderAccessID, s.Access.ID)
		headers.Set(HeaderAccessSecret, s.Access.Secret)
	}
	return headers, nil
}
