package cloud

import (
	"context"
	"errors"
	"runtime"
)

func desktopPlatform() string {
	if runtime.GOOS == "windows" {
		return "windows"
	}
	return "mac"
}

// Older relays reject Windows before consuming a login flow. Fall back to
// an unspecified platform so those relays can still sign in the device.
func (c *Client) callWithDesktopPlatform(ctx context.Context, nodes []Node, req request, device map[string]any, out any) (Node, error) {
	node, err := c.call(ctx, nodes, req, out)
	var refusal *Error
	if device["platform"] == "windows" && errors.As(err, &refusal) && refusal.Status == 400 && refusal.Code == "invalid" {
		delete(device, "platform")
		return c.call(ctx, []Node{node}, req, out)
	}
	return node, err
}
