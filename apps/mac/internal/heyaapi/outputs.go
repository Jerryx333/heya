package heyaapi

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// Output is a file or folder a task named in a report: the task
// writes 「成果：<path>」 lines, heya takes them off the report and lists
// them, newest report first, each path once. Missing is a path no longer
// there; Size is nil for a folder or a missing file.
type Output struct {
	Task       int64  `json:"task"`
	Title      string `json:"title"`
	Ref        string `json:"ref"`
	At         int64  `json:"at"`
	Path       string `json:"path"`
	Name       string `json:"name"`
	Folder     bool   `json:"folder"`
	Size       *int64 `json:"size"`
	ModifiedAt *int64 `json:"modifiedAt"`
	Missing    bool   `json:"missing,omitempty"`
	Elsewhere  string `json:"elsewhere,omitempty"`
	Reason     string `json:"reason,omitempty"`
}

// Outputs reads GET /api/outputs (this Mac only: the paths are its own).
func (c *Client) Outputs(ctx context.Context) ([]Output, error) {
	var result struct {
		Outputs []Output `json:"outputs"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/outputs", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result.Outputs, err
}

// OutputFileMax bounds a fetched output, as heya does.
const OutputFileMax = 1 << 30

// OutputFile writes one listed output to w, a folder as a zip (GET
// /api/outputs/file): for a Heya that reaches heya through a tunnel
// from another Mac, where the list's paths are not on its disk. It streams,
// past the 16 MB a JSON reply may take.
func (c *Client) OutputFile(ctx context.Context, path string, w io.Writer) error {
	if path == "" || !strings.HasPrefix(path, "/") {
		return ErrBadRequest
	}
	request, err := c.newRequest(ctx, c.Signer, http.MethodGet, "/api/outputs/file?"+url.Values{"path": {path}}.Encode(), nil, "")
	if err != nil {
		return err
	}
	client := c.HTTP
	if c.UploadHTTP != nil {
		client = c.UploadHTTP // no overall deadline: a large file takes a while
	}
	response, err := client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return &TransportError{Err: err}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
		return responseError(response.StatusCode, data, response.Header)
	}
	n, err := io.Copy(w, io.LimitReader(response.Body, OutputFileMax+1))
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return &TransportError{Err: err}
	}
	if n > OutputFileMax {
		return fmt.Errorf("%w: output too large", ErrBadResponse)
	}
	return nil
}
