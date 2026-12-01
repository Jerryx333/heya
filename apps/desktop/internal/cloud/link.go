package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

// Another way to sign in, and two accounts made one (heya-relay
// cloud/link.go): a signed-in Heya adds an email, GitHub or Google to its
// account by proving it there; when what it proved is another account's, the
// node offers to merge the two, and nothing happens until the person says yes.
// An offer that only GitHub's address brought needs a code mailed to that
// address as well (CodeTo); GitHub's address on no account is only suggested
// (SuggestEmail), added by an email code like any other.

// LoginMethod is one way to sign in to the account (GET /v1/account logins).
type LoginMethod struct {
	Kind    string `json:"kind"` // email, phone, github, google
	Display string `json:"display"`
}

// MergeOffer: the other account the proof belongs to, as the question shows
// it. Node is where it was made: offers live there alone.
type MergeOffer struct {
	Token      string        `json:"token"`
	Identities []string      `json:"identities"`
	Devices    []MergeDevice `json:"devices"`
	// CodeTo: the address (masked) a code must come from before the merge;
	// the first Merge mails it. Empty: saying yes is enough.
	CodeTo string `json:"codeTo,omitempty"`
	Node   Node   `json:"-"`
}

// MergeDevice is a device of the other account, in use.
type MergeDevice struct {
	Kind     string `json:"kind"`
	Platform string `json:"platform,omitempty"`
	Name     string `json:"name"`
}

// Linked is what adding a sign-in method came to.
type Linked struct {
	Linked bool        `json:"linked"`
	Merge  *MergeOffer `json:"merge,omitempty"`
	// SuggestEmail: GitHub's verified address, on no account yet: offer to
	// add it by email code.
	SuggestEmail string `json:"suggestEmail,omitempty"`
}

// LinkCodeStart mails a code to email to add it to s's account.
func (c *Client) LinkCodeStart(ctx context.Context, s Signer, email string) (Flow, error) {
	email = strings.TrimSpace(email)
	var out struct {
		Flow   string `json:"flow"`
		Resend int    `json:"resend"`
	}
	n, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/identities/code/start", body: map[string]string{"kind": "email", "to": email}, signer: &s}, &out)
	if err != nil {
		return Flow{}, err
	}
	return Flow{Node: n, ID: out.Flow, Kind: "email", To: email, Resend: out.Resend}, nil
}

// LinkCodeFinish adds the address f mailed a code to.
// A node from before  answers 204 with no body when the address is
// added: that is linked.
func (c *Client) LinkCodeFinish(ctx context.Context, s Signer, f Flow, code string) (Linked, error) {
	return c.linkFinish(ctx, s, f, "/v1/identities/code/finish", map[string]string{"flow": f.ID, "code": strings.TrimSpace(code)}, true)
}

// LinkOAuthStart begins adding GitHub or Google, on the intl node; the
// browser comes back to heya://login as a sign-in does.
func (c *Client) LinkOAuthStart(ctx context.Context, s Signer, kind string) (Flow, error) {
	n, ok := c.NodeByID("intl")
	if !ok {
		return Flow{}, &Error{Status: http.StatusNotFound, Code: "method"}
	}
	var out struct {
		Flow string `json:"flow"`
		URL  string `json:"url"`
	}
	if _, err := c.call(ctx, []Node{n}, request{method: http.MethodPost, path: "/v1/identities/oauth/" + url.PathEscape(kind) + "/start", signer: &s}, &out); err != nil {
		return Flow{}, err
	}
	u, err := url.Parse(out.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return Flow{}, errors.New("cloud: the node gave no sign-in page")
	}
	return Flow{Node: n, ID: out.Flow, Kind: kind, URL: out.URL}, nil
}

// LinkOAuthFinish adds the GitHub or Google the browser signed in to.
func (c *Client) LinkOAuthFinish(ctx context.Context, s Signer, f Flow, result string) (Linked, error) {
	return c.linkFinish(ctx, s, f, "/v1/identities/oauth/finish", map[string]string{"flow": f.ID, "result": result}, false)
}

func (c *Client) linkFinish(ctx context.Context, s Signer, f Flow, path string, body map[string]string, noBodyIsLinked bool) (Linked, error) {
	// Every newer answer says linked, so this only stands when there is no body.
	out := Linked{Linked: noBodyIsLinked}
	// The flow lives on its node alone.
	_, err := c.call(ctx, []Node{f.Node}, request{method: http.MethodPost, path: path, body: body, signer: &s}, &out)
	if out.Merge != nil {
		out.Merge.Node = f.Node
	}
	return out, err
}

// MergeResult: the account it is now, once merged; or the address (masked)
// a code was just mailed to, for an offer with CodeTo.
type MergeResult struct {
	Account string `json:"account"`
	CodeTo  string `json:"codeTo"`
}

// Merge says yes to an offer: s's account and the other one become one. For
// an offer with CodeTo, a call without code mails the code (CodeTo comes
// back) and one with it merges.
func (c *Client) Merge(ctx context.Context, s Signer, o MergeOffer, code string) (MergeResult, error) {
	var out MergeResult
	body := map[string]string{"token": o.Token}
	if code = strings.TrimSpace(code); code != "" {
		body["code"] = code
	}
	_, err := c.call(ctx, []Node{o.Node}, request{method: http.MethodPost, path: "/v1/account/merge", body: body, signer: &s}, &out)
	if err == nil && out.Account == "" && out.CodeTo == "" {
		err = errors.New("cloud: the node did not say which account")
	}
	return out, err
}
