package heyaapi

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"heya/apps/desktop/internal/relay"
)

// RelayInfo is how to reach heya through the Heya relay (heya-relay
// docs/protocol.md「配对串」): from the pairing string or GET /api/relay. The
// token is never printed.
type RelayInfo struct {
	URL     string `json:"url"`
	Account string `json:"account"`
	Host    string `json:"host"`
	Key     string `json:"key"`
	Token   string `json:"token"`
}

// Routes for Credentials.Route: the pairing URL, or the relay.
const (
	RouteDirect = ""
	RouteRelay  = "relay"
)

var relayID = regexp.MustCompile(`^[A-Za-z0-9_-]{22}$`)

// String never prints the token.
func (r RelayInfo) String() string { return fmt.Sprintf("RelayInfo(url=%s, host=%s)", r.URL, r.Host) }

// GoString never prints the token.
func (r RelayInfo) GoString() string { return r.String() }

// Valid reports whether every field is in shape and the key matches the host ID.
func (r RelayInfo) Valid() bool {
	key, err := base64.StdEncoding.DecodeString(r.Key)
	return err == nil && len(key) == 32 && (strings.HasPrefix(r.URL, "wss://") || strings.HasPrefix(r.URL, "ws://")) &&
		!strings.HasSuffix(r.URL, "/") && relayID.MatchString(r.Account) && relay.HostID(key) == r.Host && len(r.Token) >= 32
}

// Transport is the RoundTripper that tunnels requests through the relay.
func (r RelayInfo) Transport() *relay.Transport {
	key, _ := base64.StdEncoding.DecodeString(r.Key)
	return &relay.Transport{Config: relay.Config{URL: r.URL, Account: r.Account, Token: r.Token, Host: r.Host, HostKey: key}}
}

// Relay reads GET /api/relay; nil without error when heya has no relay.
func (c *Client) Relay(ctx context.Context) (*RelayInfo, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/relay", nil, performOptions{})
	var failure *Error
	if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var info RelayInfo
	if err := decode(data, &info); err != nil {
		return nil, err
	}
	if !info.Valid() {
		return nil, fmt.Errorf("%w: relay details are not in shape", ErrPairingMalformed)
	}
	return &info, nil
}

// UseTransport sends every request, the event stream and uploads included,
// through rt instead of straight to BaseURL.
func (c *Client) UseTransport(rt http.RoundTripper) {
	for _, h := range []*http.Client{c.HTTP, c.StreamHTTP, c.UploadHTTP, c.SlowHTTP} {
		h.Transport = rt
	}
}
