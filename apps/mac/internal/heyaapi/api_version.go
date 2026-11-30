package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

// APIMajor is the single supported HTTP contract generation, not a release number.
const APIMajor = 1

// CheckAPIVersion runs before initial loading and every SSE connection.
func (c *Client) CheckAPIVersion(ctx context.Context) error {
	data, err := c.Status(ctx)
	var missing *Error
	if errors.As(err, &missing) && missing.Status == http.StatusNotFound {
		// A heya from before 2026-10-23 has no /api/status at all.
		return &Error{Status: http.StatusUpgradeRequired, Code: "backend-too-old"}
	}
	if err != nil {
		return err
	}
	var status struct {
		Major *int `json:"apiMajor"`
	}
	if err := json.Unmarshal(data, &status); err != nil {
		return ErrBadResponse
	}
	if status.Major == nil || *status.Major < APIMajor {
		return &Error{Status: http.StatusUpgradeRequired, Code: "backend-too-old"}
	}
	if *status.Major != APIMajor {
		return &Error{Status: http.StatusUpgradeRequired, Code: "api-incompatible"}
	}
	return nil
}
