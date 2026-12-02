package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"
)

// Invite codes ( on heya-relay cloud/admin_api.go): only an
// account in the node's HEYA_ADMINS may make or list them; anyone else is
// refused with "forbidden", which is how Heya knows not to show the page.

// Invite is one invite as the node lists it. The node keeps only the code's
// hash, so the code itself is not here: it is shown once, when made.
type Invite struct {
	Note    string `json:"note"`
	Expires int64  `json:"expires"`          // unix seconds
	Added   int64  `json:"added"`            // ms
	UsedBy  string `json:"usedBy,omitempty"` // the account it let in
	UsedAt  int64  `json:"usedAt,omitempty"` // ms
}

// NewInvite is a code just made: "XXXXX-XXXXX", one account, until Expires.
type NewInvite struct {
	Code    string
	Expires time.Time
}

// MakeInvite asks for a new invite code good for days (1–90; 0 is the node's default, 14) with a note
// (who it is for, up to 60 characters).
func (c *Client) MakeInvite(ctx context.Context, s Signer, days int, note string) (NewInvite, error) {
	var out struct {
		Code    string `json:"code"`
		Expires int64  `json:"expires"`
	}
	_, err := c.call(ctx, c.order(), request{method: http.MethodPost, path: "/v1/admin/invites", body: map[string]any{"days": days, "note": note}, signer: &s}, &out)
	if err == nil && out.Code == "" {
		err = errors.New("cloud: no invite code")
	}
	return NewInvite{Code: out.Code, Expires: time.Unix(out.Expires, 0)}, err
}

// Invites lists every invite made, newest first.
func (c *Client) Invites(ctx context.Context, s Signer) ([]Invite, error) {
	var out struct {
		Invites []Invite `json:"invites"`
	}
	_, err := c.call(ctx, c.order(), request{method: http.MethodGet, path: "/v1/admin/invites", signer: &s}, &out)
	return out.Invites, err
}

// AdminAccount is the trial state and delete permission returned by GET /v1/admin/accounts.
type AdminAccount struct {
	CanDelete   bool   `json:"can_delete"`
	Account     string `json:"account"`
	Region      string `json:"region"`
	TrialEndsAt *int64 `json:"trial_ends_at"`
	Activated   *bool  `json:"activated"`
	Expired     bool   `json:"expired"`
}

func (c *Client) AdminAccounts(ctx context.Context, s Signer) ([]AdminAccount, error) {
	var out struct {
		Accounts []AdminAccount `json:"accounts"`
	}
	_, err := c.call(ctx, c.order(), request{method: http.MethodGet, path: "/v1/admin/accounts", signer: &s}, &out)
	return out.Accounts, err
}

// ErrDeleteUnknown means the node may have deleted the account.
var ErrDeleteUnknown = errors.New("cloud: account deletion outcome unknown")

func (c *Client) DeleteAccount(ctx context.Context, s Signer, account string) ([]string, error) {
	var out struct {
		Deleted []string `json:"deleted"`
	}
	nodes := c.order()
	if len(nodes) == 0 {
		return nil, ErrUnreachable
	}
	wait := c.Wait
	if wait <= 0 {
		wait = 15 * time.Second
	}
	unreachable, err := c.send(ctx, nodes[0], request{
		wait:   wait,
		method: http.MethodPost,
		path:   "/v1/admin/accounts/" + url.PathEscape(account) + "/delete",
		body:   map[string]bool{"confirm": true},
		signer: &s,
	}, &out)
	var refusal *Error
	if errors.As(err, &refusal) && refusal.Status/100 != 5 {
		c.answered(nodes[0])
		if refusal.Status == http.StatusGone {
			return []string{account}, nil
		}
		return nil, err
	}
	if unreachable || err != nil || len(out.Deleted) == 0 {
		return nil, ErrDeleteUnknown
	}
	c.answered(nodes[0])
	return out.Deleted, nil
}
