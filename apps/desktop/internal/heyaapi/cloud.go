package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// CloudPending is a device that joined the Heya cloud account and the owner
// has not been told of yet (: signing in is enough, Heya only says so
// once): its ID and name, and since when (Unix milliseconds).
type CloudPending struct {
	Device string `json:"device"`
	// Cloud: its ID in the account, to remove it there (an old-paired phone keeps another ID here).
	Cloud string `json:"cloud,omitempty"`
	Name  string `json:"name"`
	Since int64  `json:"since"`
}

// CloudPending lists the devices waiting (GET /api/cloud/pending). A heya
// not in a cloud account, or from before it, answers 404.
func (c *Client) CloudPending(ctx context.Context) ([]CloudPending, error) {
	var result struct {
		Devices []CloudPending `json:"devices"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/cloud/pending", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result.Devices, err
}

// CloudAllow lets the device use this Mac, or refuses it for good
// (POST /api/cloud/pending).
func (c *Client) CloudAllow(ctx context.Context, device string, accept bool) error {
	if device == "" {
		return fmt.Errorf("%w: invalid device", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Device string `json:"device"`
		Accept bool   `json:"accept"`
	}{device, accept})
	_, _, err := c.perform(ctx, http.MethodPost, "/api/cloud/pending", body, performOptions{})
	return err
}
