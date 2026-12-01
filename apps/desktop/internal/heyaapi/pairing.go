// Package heyaapi is the heya daemon's App API client: pairing strings, device
// keys, request signing, JSON endpoints and the event stream, as
// docs/app-api.md defines them. It has no UI dependencies, so tests and future
// windows can use it as it is.
package heyaapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	// PairingPrefix starts every pairing string `heya app pair --text` prints.
	PairingPrefix = "heyaapp:"
	// PairingVersion is the only pairing string version this client knows.
	PairingVersion = "1"
)

var (
	// ErrPairingMalformed is a string that is not a pairing string, or is damaged.
	ErrPairingMalformed = errors.New("heyaapi: malformed pairing string")
	// ErrPairingVersion is a pairing string from a newer heya.
	ErrPairingVersion = errors.New("heyaapi: unsupported pairing string version")
	// ErrPairingAddress is a pairing string whose address is not an http(s) origin.
	ErrPairingAddress = errors.New("heyaapi: pairing string address must be an http(s) origin")
	// ErrPairingExpired is a pairing string past its expiry.
	ErrPairingExpired = errors.New("heyaapi: pairing string expired")
)

// AccessToken is the Cloudflare Access service token a pairing string may
// carry. Every request sends it as CF-Access-Client-Id and
// CF-Access-Client-Secret; it is never logged or printed.
type AccessToken struct {
	ID     string `json:"id"`
	Secret string `json:"secret"`
}

// String hides both values, so an accidental %v of a token shows nothing.
func (t AccessToken) String() string { return "AccessToken(<redacted>)" }

// GoString hides both values from %#v too.
func (t AccessToken) GoString() string { return t.String() }

// usable reports whether both values fit in an HTTP header as they are.
func (t AccessToken) usable() bool {
	headerSafe := func(value string) bool {
		if value == "" || len(value) > 512 {
			return false
		}
		for i := 0; i < len(value); i++ {
			if value[i] <= 0x20 || value[i] >= 0x7f {
				return false
			}
		}
		return true
	}
	return headerSafe(t.ID) && headerSafe(t.Secret)
}

// Pairing is what a `heyaapp:1:…` string carries: where the daemon is, the
// one-time code, and when the code stops working.
type Pairing struct {
	Socket, Instance string
	// URL is the daemon's origin, http:// or https://, without a trailing /.
	URL string
	// Code is the one-time pairing code.
	Code string
	// ExpiresAt is the code's deadline.
	ExpiresAt time.Time
	// Access is the Cloudflare Access token, when the pairing string has one.
	Access *AccessToken
	// Relay is the Heya relay, when heya has one; left out when not in shape.
	Relay *RelayInfo
}

// String never prints the pairing code. The app never calls String or
// GoString itself (only GoString and the leak test do): fmt does, so a pairing
// that reaches a log stays masked (deadcode lists them; kept on purpose).
func (p Pairing) String() string {
	return fmt.Sprintf("Pairing(url=%s, expires=%s)", p.URL, p.ExpiresAt.Format(time.RFC3339))
}

// GoString never prints the pairing code.
func (p Pairing) GoString() string { return p.String() }

// ParsePairing reads `heyaapp:1:<base64url JSON>`. Whitespace is ignored, so a
// string wrapped by the terminal still parses. The JSON is
// {"url","code","exp"} plus an optional "access":{"id","secret"}.
func ParsePairing(raw string, now time.Time) (Pairing, error) {
	text := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, raw)
	if !strings.HasPrefix(text, PairingPrefix) {
		return Pairing{}, ErrPairingMalformed
	}
	version, payload, ok := strings.Cut(strings.TrimPrefix(text, PairingPrefix), ":")
	if !ok || version == "" {
		return Pairing{}, ErrPairingMalformed
	}
	if !isDigits(version) {
		return Pairing{}, ErrPairingMalformed
	}
	if version != PairingVersion {
		return Pairing{}, ErrPairingVersion
	}
	decoded, err := decodeBase64URL(payload)
	if err != nil {
		return Pairing{}, fmt.Errorf("%w: payload is not base64url", ErrPairingMalformed)
	}
	var body struct {
		Socket   string          `json:"socket"`
		Instance string          `json:"instance"`
		URL      string          `json:"url"`
		Code     string          `json:"code"`
		Exp      json.RawMessage `json:"exp"`
		Access   *AccessToken    `json:"access"`
		Relay    *RelayInfo      `json:"relay"`
	}
	if err := json.Unmarshal(decoded, &body); err != nil {
		return Pairing{}, fmt.Errorf("%w: payload is not the expected JSON", ErrPairingMalformed)
	}
	if body.Code == "" || !validPairingCode(body.Code) {
		return Pairing{}, fmt.Errorf("%w: code is missing or invalid", ErrPairingMalformed)
	}
	exp, err := parseExpiry(body.Exp)
	if err != nil {
		return Pairing{}, err
	}
	origin, err := pairingOrigin(body.URL)
	if err != nil {
		return Pairing{}, err
	}
	if body.Access != nil && !body.Access.usable() {
		return Pairing{}, fmt.Errorf("%w: access token is missing or invalid", ErrPairingMalformed)
	}
	expiresAt := time.UnixMilli(exp)
	if !expiresAt.After(now) {
		return Pairing{}, ErrPairingExpired
	}
	if body.Relay != nil && !body.Relay.Valid() {
		body.Relay = nil
	}
	return Pairing{Socket: body.Socket, Instance: body.Instance, URL: origin, Code: body.Code, ExpiresAt: expiresAt, Access: body.Access, Relay: body.Relay}, nil
}

func validPairingCode(code string) bool {
	for i := 0; i < len(code); i++ {
		c := code[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

func isDigits(text string) bool {
	if text == "" {
		return false
	}
	for i := 0; i < len(text); i++ {
		if text[i] < '0' || text[i] > '9' {
			return false
		}
	}
	return true
}

// parseExpiry reads the contract's millisecond timestamp, also when it comes
// as a whole JSON number with a fraction.
func parseExpiry(raw json.RawMessage) (int64, error) {
	if len(raw) == 0 {
		return 0, fmt.Errorf("%w: exp is missing", ErrPairingMalformed)
	}
	if value, err := strconv.ParseInt(string(raw), 10, 64); err == nil {
		if value <= 0 {
			return 0, fmt.Errorf("%w: exp is not a positive timestamp", ErrPairingMalformed)
		}
		return value, nil
	}
	value, err := strconv.ParseFloat(string(raw), 64)
	if err != nil || value <= 0 || value > 9e15 || value != float64(int64(value)) {
		return 0, fmt.Errorf("%w: exp is not a millisecond timestamp", ErrPairingMalformed)
	}
	return int64(value), nil
}

// pairingOrigin accepts http(s)://host[:port] and drops one trailing slash,
// because request paths are appended to it and signed exactly as sent.
func pairingOrigin(text string) (string, error) {
	trimmed := strings.TrimSuffix(text, "/")
	if trimmed == "" {
		return "", ErrPairingAddress
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" || parsed.Hostname() == "" {
		return "", ErrPairingAddress
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", ErrPairingAddress
	}
	if parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.User != nil {
		return "", ErrPairingAddress
	}
	return scheme + "://" + parsed.Host, nil
}

// decodeBase64URL accepts the unpadded base64url of a pairing string, and
// tolerates trailing '=' padding.
func decodeBase64URL(text string) ([]byte, error) {
	text = strings.TrimRight(text, "=")
	if text == "" {
		return nil, errors.New("empty")
	}
	return base64.RawURLEncoding.DecodeString(text)
}
