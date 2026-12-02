package cloud

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"heya/apps/desktop/locales"
	"slices"
	"strconv"
	"sync"
	"time"
)

// Wait is how long a node may take to answer before the other is tried
// (design §1.4: four seconds, then the other node).
const Wait = 4 * time.Second

// Client talks to the cloud nodes. Nodes are in the order to try; the one
// that answered last is tried first next time.
type Client struct {
	Nodes []Node
	// HTTP is the client for every request (nil: one without redirects).
	HTTP *http.Client
	// Wait is how long one node may take (0: Wait).
	Wait                 time.Duration
	Now                  func() time.Time
	OnActivationRequired func(device string, started time.Time)

	mu   sync.Mutex
	last string // the node that answered last
}

// Error is a node's refusal: its status and error code, never its body.
type Error struct {
	Status int
	Code   string
	Node   string // for use-node: where to go instead
}

func (e *Error) Error() string { return fmt.Sprintf("cloud: %d %s", e.Status, e.Code) }

// ErrUnreachable: no node answered in time.
var ErrUnreachable = errors.New("cloud: no node answered")

// Code is err's error code from a node, or "".
func Code(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

// Describe says what went wrong, in words for the page.
func Describe(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, ErrUnreachable) {
		return locales.CloudNodesUnreachable()
	}
	if errors.Is(err, context.Canceled) {
		return locales.CloudCanceled()
	}
	switch Code(err) {
	case "bad-code":
		return locales.CloudBadCode()
	case "flow-gone":
		return locales.CloudFlowExpired()
	case "rate-limited":
		return locales.CloudRateLimited()
	case "revoked", "unauthorized":
		return locales.CloudMacRemoved()
	case "starting":
		return locales.CloudStarting()
	case "method", "not-found":
		return locales.CloudMethodUnsupported()
	case "invalid":
		return locales.CloudInvalidInput()
	case "key-revoked":
		return locales.CloudKeyRevoked()
	case "invite-required":
		return locales.CloudInviteRequired()
	case "account-disabled":
		return locales.CloudAccountDisabled()
	case "provider":
		return locales.CloudProviderFailed()
	case "identity-taken":
		return locales.CloudLinkTaken()
	case "use-email":
		return locales.CloudUseEmail()
	}
	var e *Error
	if errors.As(err, &e) {
		// A node's own words are not shown: only its status.
		return locales.CloudServerRefused(e.Status)
	}
	return locales.CloudUnexpectedError(err.Error())
}

func (c *Client) http() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (c *Client) wait() time.Duration {
	if c.Wait > 0 {
		return c.Wait
	}
	return Wait
}

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// order is the nodes to try: the one that answered last, then the rest.
func (c *Client) order() []Node {
	c.mu.Lock()
	last := c.last
	c.mu.Unlock()
	out := make([]Node, 0, len(c.Nodes))
	for _, n := range c.Nodes {
		if n.ID == last {
			out = append(out, n)
		}
	}
	for _, n := range c.Nodes {
		if n.ID != last {
			out = append(out, n)
		}
	}
	return out
}

func (c *Client) answered(n Node) {
	c.mu.Lock()
	c.last = n.ID
	c.mu.Unlock()
}

// NodeByID is the node with that ID.
func (c *Client) NodeByID(id string) (Node, bool) {
	for _, n := range c.Nodes {
		if n.ID == id {
			return n, true
		}
	}
	return Node{}, false
}

// Signer is a signed-in device: its ID and private key.
type Signer struct {
	Device string
	Key    *ecdsa.PrivateKey
}

// request is one call to one node.
type request struct {
	method, path string
	body         any
	signer       *Signer
	wait         time.Duration
}

// send makes r to node n within the wait; it reports whether the node
// failed to answer (a dropped connection, the wait, a gateway or a node
// starting up), which sends the call on to the next node.
func (c *Client) send(ctx context.Context, n Node, r request, out any) (unreachable bool, err error) {
	started := time.Now()
	var raw []byte
	if r.body != nil {
		if raw, err = json.Marshal(r.body); err != nil {
			return false, err
		}
	}
	parent := ctx
	wait := r.wait
	if wait <= 0 {
		wait = c.wait()
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.method, n.API+r.path, bytes.NewReader(raw))
	if err != nil {
		return false, err
	}
	req.Header.Set("Content-Type", "application/json")
	if r.signer != nil {
		if err := sign(req, n.ID, r.path, raw, *r.signer, c.now()); err != nil {
			return false, err
		}
	}
	resp, err := c.http().Do(req)
	if err != nil {
		if parent.Err() != nil {
			return false, parent.Err()
		}
		return true, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return true, err
	}
	switch resp.StatusCode {
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		var e struct{ Error string }
		_ = json.Unmarshal(data, &e)
		return true, &Error{Status: resp.StatusCode, Code: e.Error}
	}
	if resp.StatusCode/100 != 2 {
		var e struct {
			Error string `json:"error"`
			Node  string `json:"node"`
		}
		_ = json.Unmarshal(data, &e)
		if e.Error == "" {
			e.Error = strconv.Itoa(resp.StatusCode)
		}
		if resp.StatusCode == http.StatusForbidden && e.Error == "activation-required" && r.signer != nil && c.OnActivationRequired != nil {
			c.OnActivationRequired(r.signer.Device, started)
		}
		return false, &Error{Status: resp.StatusCode, Code: e.Error, Node: e.Node}
	}
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			return false, fmt.Errorf("cloud: unreadable answer from %s", n.ID)
		}
	}
	return false, nil
}

// call tries the nodes in turn until one answers; the node that did is
// returned. A refusal (4xx) is an answer: the other node has the same
// roster and would say the same.
func (c *Client) call(ctx context.Context, nodes []Node, r request, out any) (Node, error) {
	var last error
	for _, n := range nodes {
		unreachable, err := c.send(ctx, n, r, out)
		if !unreachable {
			if err == nil || Code(err) != "" {
				c.answered(n)
			}
			return n, err
		}
		if ctx.Err() != nil {
			return Node{}, ctx.Err()
		}
		last = err
	}
	if last != nil {
		return Node{}, fmt.Errorf("%w (%v)", ErrUnreachable, last)
	}
	return Node{}, ErrUnreachable
}

// SignedString is what a device signs for each request (heya-relay
// cloud/auth.go SignedString): the node's ID stops a request signed for one
// node being replayed at the other.
func SignedString(node, method, path, ts, nonce string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return []byte("heya-cloud-v1\n" + node + "\n" + method + "\n" + path + "\n" + ts + "\n" + nonce + "\n" + hex.EncodeToString(sum[:]))
}

func sign(req *http.Request, node, path string, body []byte, s Signer, now time.Time) error {
	nonce := make([]byte, 18)
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	ts, n := strconv.FormatInt(now.UnixMilli(), 10), base64.RawURLEncoding.EncodeToString(nonce)
	sum := sha256.Sum256(SignedString(node, req.Method, path, ts, n, body))
	sig, err := ecdsa.SignASN1(rand.Reader, s.Key, sum[:])
	if err != nil {
		return err
	}
	req.Header.Set("X-Heya-Device", s.Device)
	req.Header.Set("X-Heya-Timestamp", ts)
	req.Header.Set("X-Heya-Nonce", n)
	req.Header.Set("X-Heya-Signature", base64.StdEncoding.EncodeToString(sig))
	return nil
}

// Methods are the ways to sign in the first node that answers offers
// (email, sms, github, google), and that node.
// Methods are the sign-in methods of the node that answers first, with the
// ones it sends to another node (via: cn sends Google to intl) after them:
// every way to sign in is listed wherever you are (「不用区分
// 大陆还是海外，直接都列出来」).
func (c *Client) Methods(ctx context.Context) ([]string, Node, error) {
	var out struct {
		Methods []string          `json:"methods"`
		Via     map[string]string `json:"via"`
	}
	n, err := c.call(ctx, c.order(), request{method: http.MethodGet, path: "/v1/auth/methods"}, &out)
	methods := out.Methods
	for _, kind := range []string{"github", "google"} {
		if _, ok := out.Via[kind]; ok && !slices.Contains(methods, kind) {
			methods = append(methods, kind)
		}
	}
	return methods, n, err
}

// Device is one device of the account (GET /v1/devices).
type Device struct {
	ID   string `json:"id"`
	Kind string `json:"kind"` // host (a Mac's heya) | client (Heya on a Mac or iPhone)
	// Platform: clients that said what they run on at sign-in, "ios" | "android" | "mac" | "windows"; empty for older ones.
	Platform string `json:"platform,omitempty"`
	Name     string `json:"name"`
	Added    int64  `json:"added"` // ms
	Self     bool   `json:"self"`
	Online   bool   `json:"online"` // hosts: connected to the node that answered
	HostKey  []byte `json:"hostKey,omitempty"`
}

// Account is GET /v1/account: the identities shown masked.
type Account struct {
	Account    string   `json:"account"`
	Region     string   `json:"region"`
	Identities []string `json:"identities"`
	// Logins: the same, with their kind; older nodes leave it out.
	Logins       []LoginMethod `json:"logins,omitempty"`
	Device       string        `json:"device"`
	Trial        *Trial        `json:"trial"`
	Activated    *bool         `json:"activated"`
	ContactEmail string        `json:"contact_email"`
}

type Trial struct {
	EndsAt *int64 `json:"ends_at"`
}

// IsActivated treats an absent field as a legacy account with full access.
func (a Account) IsActivated() bool { return a.Activated == nil || *a.Activated }

func (c *Client) Activate(ctx context.Context, s Signer, code string) error {
	_, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/account/activate", body: map[string]string{"code": code}, signer: &s}, nil)
	return err
}

// Devices lists the account's devices that are not removed.
func (c *Client) Devices(ctx context.Context, s Signer) ([]Device, error) {
	var out struct {
		Devices []Device `json:"devices"`
	}
	_, err := c.call(ctx, c.order(), request{method: http.MethodGet, path: "/v1/devices", signer: &s}, &out)
	return out.Devices, err
}

// Account reads who is signed in.
func (c *Client) Account(ctx context.Context, s Signer) (Account, error) {
	var out Account
	_, err := c.call(ctx, c.order(), request{method: http.MethodGet, path: "/v1/account", signer: &s}, &out)
	return out, err
}

// Rename names a device of the account anew (1–40 characters).
func (c *Client) Rename(ctx context.Context, s Signer, id, name string) error {
	_, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/devices/" + url.PathEscape(id) + "/name", body: map[string]string{"name": name}, signer: &s}, nil)
	return err
}

// Revoke removes a device from the account for good; removing this one
// signs out, and its key can never sign in again.
func (c *Client) Revoke(ctx context.Context, s Signer, id string) error {
	_, err := c.call(ctx, c.order(), request{method: http.MethodDelete, path: "/v1/devices/" + url.PathEscape(id), signer: &s}, nil)
	return err
}

// Enroll asks for a one-time code that brings this Mac's heya into the
// account (five minutes, on the node that answered: heya must claim it
// there).
func (c *Client) Enroll(ctx context.Context, s Signer) (string, Node, error) {
	var out struct {
		Code string `json:"code"`
	}
	n, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/hosts/enroll", signer: &s}, &out)
	if err == nil && out.Code == "" {
		err = errors.New("cloud: no enrolment code")
	}
	return out.Code, n, err
}
