package cloud

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

// Flow is a sign-in under way, bound to the node it began on.
type Flow struct {
	Node   Node
	ID     string
	Kind   string // email, github, google
	To     string // the email address, for the page
	Resend int    // seconds before another code may be asked for
	URL    string // OAuth: the page to open in the browser
}

// Login is a finished sign-in.
type Login struct {
	Account string `json:"account"`
	Device  string `json:"device"`
	New     bool   `json:"new"` // the account was made by this sign-in
	// Merge: the address this sign-in proved is another account's.
	Merge *MergeOffer `json:"merge,omitempty"`
	// SuggestEmail: GitHub's verified address, on no account yet.
	SuggestEmail string `json:"suggestEmail,omitempty"`
}

// NewDevice is this Mac as it signs in: its name and key. The key is the
// one Heya signs heya's App API with too (design §2.1: one key for the
// relay, the cloud and heya), so heya knows the Mac it already paired with.
type NewDevice struct {
	Name string
	Key  *ecdsa.PrivateKey
	// Invite: the invite code a new account signs up with; empty for an existing one.
	Invite string
}

func (d NewDevice) public() ([]byte, error) {
	if d.Key == nil {
		return nil, errors.New("cloud: no key")
	}
	return d.Key.PublicKey.Bytes()
}

// JoinMessage is what a signing-in device signs: it binds the flow to its
// key (heya-relay cloud/auth.go JoinMessage).
func JoinMessage(flow string, key []byte) []byte {
	return []byte("heya-cloud-v1 join\n" + flow + "\n" + base64.StdEncoding.EncodeToString(key))
}

// StartCode mails a six-digit code to email. It goes to the first node
// that answers; the code must be given back to that node.
func (c *Client) StartCode(ctx context.Context, email string) (Flow, error) {
	email = strings.TrimSpace(email)
	var out struct {
		Flow   string `json:"flow"`
		Resend int    `json:"resend"`
	}
	n, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/auth/code/start", body: map[string]string{"kind": "email", "to": email}}, &out)
	if err != nil {
		return Flow{}, err
	}
	return Flow{Node: n, ID: out.Flow, Kind: "email", To: email, Resend: out.Resend}, nil
}

// FinishCode signs in with the code mailed for f.
func (c *Client) FinishCode(ctx context.Context, f Flow, code string, d NewDevice) (Login, error) {
	return c.finish(ctx, f, "/v1/auth/code/finish", map[string]any{"code": strings.TrimSpace(code)}, d)
}

// OAuthStart begins a GitHub or Google sign-in on the intl node (the only
// one that does them); the browser opens f.URL and comes back to Heya at
// heya://login?r=<result>.
func (c *Client) OAuthStart(ctx context.Context, kind string) (Flow, error) {
	n, ok := c.NodeByID("intl")
	if !ok {
		return Flow{}, &Error{Status: http.StatusNotFound, Code: "method"}
	}
	var out struct {
		Flow string `json:"flow"`
		URL  string `json:"url"`
	}
	if _, err := c.call(ctx, []Node{n}, request{method: http.MethodPost, path: "/v1/auth/oauth/" + url.PathEscape(kind) + "/start"}, &out); err != nil {
		return Flow{}, err
	}
	u, err := url.Parse(out.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return Flow{}, errors.New("cloud: the node gave no sign-in page")
	}
	return Flow{Node: n, ID: out.Flow, Kind: kind, URL: out.URL}, nil
}

// OAuthFinish signs in with the result the browser brought back.
func (c *Client) OAuthFinish(ctx context.Context, f Flow, result string, d NewDevice) (Login, error) {
	return c.finish(ctx, f, "/v1/auth/oauth/finish", map[string]any{"result": result}, d)
}

func (c *Client) finish(ctx context.Context, f Flow, path string, body map[string]any, d NewDevice) (Login, error) {
	key, err := d.public()
	if err != nil {
		return Login{}, err
	}
	sum := sha256.Sum256(JoinMessage(f.ID, key))
	sig, err := ecdsa.SignASN1(rand.Reader, d.Key, sum[:])
	if err != nil {
		return Login{}, err
	}
	body["flow"], body["sig"] = f.ID, sig
	device := map[string]any{"kind": "client", "platform": desktopPlatform(), "name": d.Name, "key": key}
	if invite := strings.TrimSpace(d.Invite); invite != "" {
		device["invite"] = invite
	}
	body["device"] = device
	var out Login
	// The flow lives on its node alone: no other is tried.
	_, err = c.callWithDesktopPlatform(ctx, []Node{f.Node}, request{method: http.MethodPost, path: path, body: body}, device, &out)
	if err == nil && (out.Account == "" || out.Device == "") {
		err = errors.New("cloud: the node did not say who signed in")
	}
	if out.Merge != nil {
		out.Merge.Node = f.Node
	}
	return out, err
}

// OAuthResult reads heya://login?r=<result> (or ?error=<code>), the page
// the node sends the browser back to.
func OAuthResult(raw string) (result string, err error) {
	u, perr := url.Parse(raw)
	if perr != nil || u.Scheme != "heya" || (u.Host != "login" && strings.Trim(u.Opaque, "/") != "login") {
		return "", errors.New("cloud: not a sign-in link")
	}
	q := u.Query()
	if code := q.Get("error"); code != "" {
		// Only the errors a node sends back (cloud/auth.go OAuthCallback):
		// any other is not ours, and its words never reach the page.
		if code != "flow-gone" && code != "provider" {
			return "", errors.New("cloud: not a sign-in link")
		}
		return "", &Error{Status: http.StatusBadRequest, Code: code}
	}
	if r := q.Get("r"); r != "" {
		return r, nil
	}
	return "", errors.New("cloud: the sign-in link has no result")
}

// Mask shows an email address as the account page does: a***@qq.com.
func Mask(email string) string {
	user, domain, ok := strings.Cut(strings.TrimSpace(email), "@")
	if !ok || user == "" {
		return email
	}
	r := []rune(user)
	return string(r[0]) + "***@" + domain
}
