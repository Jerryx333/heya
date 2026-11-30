package cloud

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"time"
)

// Device codes (heya-relay docs/design/cloud-account.md §1.4b,,
//): a new device shows a code, a signed-in Heya
// approves it, the new device is in the account.

// DeviceCode is a sign-in waiting for approval, on the node it began on.
type DeviceCode struct {
	Node     Node
	Code     string // secret: only this device polls with it
	UserCode string // ABCD-EFGH, shown to the person
	Expires  time.Time
	Interval time.Duration
}

// Asking is the device a code belongs to, shown before approving.
type Asking struct {
	Node     Node   `json:"-"`
	Device   string `json:"device"` // its ID in the account once approved
	Kind     string `json:"kind"`   // host (a Mac's heya) | client
	Platform string `json:"platform"`
	Name     string `json:"name"`
}

// HostMessage is heya-relay cloud/auth.go HostMessage; a client's hostKey is empty.
func HostMessage(purpose, code string, key, hostKey []byte) []byte {
	return []byte("heya-cloud-v1 " + purpose + "\n" + code + "\n" + base64.StdEncoding.EncodeToString(key) + "\n" + base64.StdEncoding.EncodeToString(hostKey))
}

// StartDeviceCode asks the first node that answers for a code this Mac
// shows; DeviceCodeLogin then waits for it there.
func (c *Client) StartDeviceCode(ctx context.Context, d NewDevice) (DeviceCode, error) {
	key, err := d.public()
	if err != nil {
		return DeviceCode{}, err
	}
	sum := sha256.Sum256(HostMessage("devicecode", "", key, nil))
	sig, err := ecdsa.SignASN1(rand.Reader, d.Key, sum[:])
	if err != nil {
		return DeviceCode{}, err
	}
	var out struct {
		DeviceCode string `json:"deviceCode"`
		UserCode   string `json:"userCode"`
		ExpiresIn  int    `json:"expiresIn"`
		Interval   int    `json:"interval"`
	}
	device := map[string]any{"kind": "client", "platform": desktopPlatform(), "name": d.Name, "key": key}
	body := map[string]any{"device": device, "sig": sig}
	n, err := c.callWithDesktopPlatform(ctx, c.order(), request{method: http.MethodPost, path: "/v1/auth/device/start", body: body}, device, &out)
	if err != nil {
		return DeviceCode{}, err
	}
	if out.DeviceCode == "" || out.UserCode == "" {
		return DeviceCode{}, errors.New("cloud: the node gave no code")
	}
	interval := time.Duration(max(out.Interval, 1)) * time.Second
	return DeviceCode{Node: n, Code: out.DeviceCode, UserCode: out.UserCode, Expires: c.now().Add(time.Duration(out.ExpiresIn) * time.Second), Interval: interval}, nil
}

// DeviceCodeLogin polls until the code is approved (the login), gone or
// expired (flow-gone), or ctx ends.
func (c *Client) DeviceCodeLogin(ctx context.Context, dc DeviceCode) (Login, error) {
	for {
		// Past its time the code is gone, whether or not the node says so
		// (it may not answer at all: codex-sol 第三轮).
		if !dc.Expires.IsZero() && !c.now().Before(dc.Expires) {
			return Login{}, &Error{Status: http.StatusGone, Code: "flow-gone"}
		}
		var out Login
		_, err := c.call(ctx, []Node{dc.Node}, request{method: http.MethodPost, path: "/v1/auth/device/poll", body: map[string]any{"deviceCode": dc.Code}}, &out)
		switch {
		case err == nil && out.Account != "" && out.Device != "":
			return out, nil
		case err == nil:
			return Login{}, errors.New("cloud: the node did not say who signed in")
		case Code(err) != "pending" && !errors.Is(err, ErrUnreachable):
			return Login{}, err
		}
		select {
		case <-ctx.Done():
			return Login{}, ctx.Err()
		case <-time.After(dc.Interval):
		}
	}
}

// ShowDeviceCode finds the device that shows userCode. The code lives on
// the node it began on alone, so each node is asked until one knows it.
func (c *Client) ShowDeviceCode(ctx context.Context, s Signer, userCode string) (Asking, error) {
	var last error = ErrUnreachable
	unreachable := false
	for _, n := range c.order() {
		var out Asking
		_, err := c.call(ctx, []Node{n}, request{method: http.MethodPost, path: "/v1/auth/device/show", body: map[string]any{"userCode": userCode}, signer: &s}, &out)
		if err == nil {
			out.Node = n
			return out, nil
		}
		if ctx.Err() != nil {
			return Asking{}, ctx.Err()
		}
		last = err
		unreachable = unreachable || errors.Is(err, ErrUnreachable)
		// Another node may have it: try on after "unknown" or no answer.
		if c := Code(err); c != "flow-gone" && c != "not-found" && !errors.Is(err, ErrUnreachable) {
			return Asking{}, err
		}
	}
	// A node that did not answer may be the one with the code: that is no
	// answer, not a wrong code (codex-sol 第三轮).
	if unreachable {
		return Asking{}, ErrUnreachable
	}
	return Asking{}, last
}

// ApproveDeviceCode lets the device a.Node found in: it joins the account.
func (c *Client) ApproveDeviceCode(ctx context.Context, s Signer, a Asking, userCode string) error {
	var out struct {
		Device string `json:"device"`
	}
	_, err := c.call(ctx, []Node{a.Node}, request{method: http.MethodPost, path: "/v1/auth/device/approve", body: map[string]any{"userCode": userCode}, signer: &s}, &out)
	if err == nil && out.Device != a.Device {
		err = errors.New("cloud: the node approved another device")
	}
	return err
}
