package heyaapi

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

func LocalSocketSupported() bool { return localSocketSupported }

func LocalSocketOrigin(origin string) bool {
	u, err := url.Parse(origin)
	return localSocketSupported && err == nil && u.Scheme == "http" &&
		(u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")
}

// VerifyLocalSocket checks an advertised binding before accepting it.
func VerifyLocalSocket(ctx context.Context, origin, socket, instance string) error {
	conn, err := (localDialer{origin, socket, instance, localPeerUID}).dial(ctx, "", "")
	if err != nil {
		return err
	}
	return conn.Close()
}

// UseLocalSocket installs the same verified dialer on all request transports.
func (c *Client) UseLocalSocket(socket, instance string) error {
	if !LocalSocketOrigin(c.BaseURL) {
		return errors.New("heyaapi: local socket requires a loopback HTTP origin")
	}
	dialer := localDialer{c.BaseURL, socket, instance, localPeerUID}
	for _, h := range []*http.Client{c.HTTP, c.StreamHTTP, c.UploadHTTP, c.SlowHTTP} {
		transport := h.Transport.(*http.Transport).Clone()
		transport.Proxy = nil
		transport.DialContext = dialer.dial
		h.Transport = transport
	}
	return nil
}

type localDirectory struct {
	dev, ino uint64
	uid      uint32
	mode     os.FileMode
}

type localDialer struct {
	origin, socket, instance string
	peerUID                  func(*net.UnixConn) (uint32, error)
}

func (d localDialer) dial(ctx context.Context, _, _ string) (net.Conn, error) {
	id, err := base64.RawURLEncoding.DecodeString(d.instance)
	if !LocalSocketOrigin(d.origin) || !filepath.IsAbs(d.socket) || filepath.Clean(d.socket) != d.socket ||
		err != nil || len(id) != 32 {
		return nil, errors.New("heyaapi: invalid local socket binding")
	}
	parent := filepath.Dir(d.socket)
	before, err := localDirectoryStat(parent)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", d.socket)
	if err != nil {
		return nil, err
	}
	verified := false
	defer func() {
		if !verified {
			_ = conn.Close()
		}
	}()
	peer, err := d.peerUID(conn.(*net.UnixConn))
	if err != nil || peer != before.uid {
		return nil, errors.New("heyaapi: local socket peer UID mismatch or unavailable")
	}
	after, err := localDirectoryStat(parent)
	if err != nil {
		return nil, err
	}
	if before != after {
		return nil, errors.New("heyaapi: local socket directory changed during dial")
	}
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.origin+"/api/local/instance", nil)
	if err != nil {
		return nil, err
	}
	if err := req.Write(conn); err != nil {
		return nil, err
	}
	reader := bufio.NewReader(conn)
	resp, err := http.ReadResponse(reader, req)
	if err != nil {
		return nil, errors.New("heyaapi: invalid local instance response")
	}
	if resp.StatusCode != http.StatusOK || resp.Close || resp.ContentLength > 256 {
		return nil, errors.New("heyaapi: invalid local instance response")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 257))
	var identity struct {
		Instance string `json:"instance"`
	}
	if err != nil || len(raw) > 256 || json.Unmarshal(raw, &identity) != nil || reader.Buffered() != 0 {
		return nil, errors.New("heyaapi: invalid local instance response")
	}
	_ = resp.Body.Close()
	if identity.Instance != d.instance {
		return nil, errors.New("heyaapi: local socket instance mismatch")
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return nil, err
	}
	verified = true
	return conn, nil
}
