package heyaapi

import (
	"context"
	"errors"
	"net/http"
	"time"
)

// CloudUsers is the 所有用户 page: every Heya cloud account, read by
// heya on the owner's Mac from both nodes (GET /api/cloud/users).
type CloudUsers struct {
	At       int64       `json:"at"`
	Ops      int         `json:"ops"`
	Sync     string      `json:"sync"`
	Accounts []CloudUser `json:"accounts"`
}

type CloudUser struct {
	CanDelete   bool              `json:"can_delete"`
	TrialEndsAt *int64            `json:"trial_ends_at"`
	Activated   *bool             `json:"activated"`
	Expired     bool              `json:"expired"`
	ID          string            `json:"id"`
	Region      string            `json:"region"`
	Created     time.Time         `json:"created"`
	Identities  []string          `json:"identities"`
	Devices     []CloudUserDevice `json:"devices"`
}

type CloudUserDevice struct {
	ID       string     `json:"id"`
	Kind     string     `json:"kind"`
	Platform string     `json:"platform"`
	Name     string     `json:"name"`
	Added    time.Time  `json:"added"`
	Revoked  *time.Time `json:"revoked"`
	LastSeen *time.Time `json:"lastSeen"`
}

// ErrNoCloudUsers: this heya has no such page (not the owner's, or Heya
// reaches it through a tunnel; the route is this Mac only).
var ErrNoCloudUsers = errors.New("no cloud users page")

// CloudUsers reads GET /api/cloud/users; fresh skips heya's minute of cache.
func (c *Client) CloudUsers(ctx context.Context, fresh bool) (CloudUsers, error) {
	path := "/api/cloud/users"
	if fresh {
		path += "?fresh=1"
	}
	// heya's run of the script may take its 90 s (ssh to both nodes); slow outlasts it.
	return c.cloudUsers(ctx, path, performOptions{slow: true})
}

// CloudUsersLast is heya's last list at once, without reading the nodes;
// At is 0 when heya has none yet. A heya from before  answers 400.
func (c *Client) CloudUsersLast(ctx context.Context) (CloudUsers, error) {
	return c.cloudUsers(ctx, "/api/cloud/users?last=1", performOptions{})
}

func (c *Client) cloudUsers(ctx context.Context, path string, options performOptions) (CloudUsers, error) {
	var out CloudUsers
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, options)
	var failure *Error
	if errors.As(err, &failure) && (failure.Status == http.StatusNotFound || failure.Status == http.StatusForbidden && failure.Code == "local-only") {
		return out, ErrNoCloudUsers
	}
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
