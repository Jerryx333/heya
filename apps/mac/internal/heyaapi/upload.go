package heyaapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// streamBody is a request body read from its source on every attempt, so a
// large file is never held in memory; its digest is signed up front.
type streamBody struct {
	digest string
	size   int64
	open   func() (io.ReadCloser, error)
}

func (c *Client) newStreamRequest(ctx context.Context, signer *Signer, method, path string, body *streamBody) (*http.Request, error) {
	if !strings.HasPrefix(path, "/") {
		return nil, fmt.Errorf("%w: path must start with /", ErrBadRequest)
	}
	reader, err := body.open()
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, reader)
	if err != nil {
		reader.Close()
		return nil, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	request.ContentLength = body.size
	request.Header.Set("Content-Type", "application/octet-stream")
	headers, err := signer.HeadersFor(method, path, body.digest)
	if err != nil {
		reader.Close()
		return nil, err
	}
	for name, values := range headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	return request, nil
}

// UploadFile sends a local file of any type and size, with its name. The
// server decides whether it is an image (by its first bytes) or a file.
func (c *Client) UploadFile(ctx context.Context, path, name string) (Attachment, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return Attachment{}, fmt.Errorf("%w: not a readable file", ErrBadRequest)
	}
	file, err := os.Open(path)
	if err != nil {
		return Attachment{}, fmt.Errorf("%w: not a readable file", ErrBadRequest)
	}
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	file.Close()
	if err != nil || size != info.Size() {
		return Attachment{}, fmt.Errorf("%w: not a readable file", ErrBadRequest)
	}
	return c.upload(ctx, name, &streamBody{digest: hex.EncodeToString(hash.Sum(nil)), size: size, open: func() (io.ReadCloser, error) {
		return os.Open(path)
	}})
}

// UploadBytes sends data held in memory, such as a pasted screenshot.
func (c *Client) UploadBytes(ctx context.Context, name string, data []byte) (Attachment, error) {
	if len(data) == 0 {
		return Attachment{}, ErrBadRequest
	}
	return c.upload(ctx, name, &streamBody{digest: BodySHA256(data), size: int64(len(data)), open: func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(data)), nil
	}})
}

func (c *Client) upload(ctx context.Context, name string, body *streamBody) (Attachment, error) {
	path := "/api/attachments"
	if name != "" {
		path += "?name=" + url.QueryEscape(name)
	}
	_, data, err := c.perform(ctx, http.MethodPost, path, nil, performOptions{
		stream: body, retryBusy: true, okStatus: map[int]bool{http.StatusCreated: true},
	})
	if err != nil {
		return Attachment{}, err
	}
	var result Attachment
	if err := decode(data, &result); err != nil {
		return Attachment{}, err
	}
	if !validAttachmentID(result.ID) || result.Size != body.size {
		return Attachment{}, ErrBadResponse
	}
	return result, nil
}
