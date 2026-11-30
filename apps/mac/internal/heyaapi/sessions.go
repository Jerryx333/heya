package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
)

type OwnerSession struct {
	ID      string `json:"id"`
	Host    string `json:"host"`
	Agent   string `json:"agent"`
	Repo    string `json:"repo"`
	State   string `json:"state"`
	Since   int64  `json:"since"`
	Tool    string `json:"tool"`
	Summary string `json:"summary"`
	Seen    bool   `json:"seen"`
	// Title is the owner's first words in it, for local sessions with a
	// transcript.
	Title string `json:"title,omitempty"`
}
type SessionsResponse struct {
	Sessions    []OwnerSession `json:"sessions"`
	Unreachable []string       `json:"unreachable"`
}

var sessionID = regexp.MustCompile("^[0-9a-f]{16}$")

func (c *Client) Sessions(ctx context.Context) (SessionsResponse, error) {
	var result SessionsResponse
	_, data, err := c.perform(ctx, http.MethodGet, "/api/sessions", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}
func (c *Client) MarkSessionSeen(ctx context.Context, id string, since int64) error {
	if !sessionID.MatchString(id) || since < 0 || since > 9007199254740991 {
		return fmt.Errorf("%w: invalid session seen", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Since int64 `json:"since"`
	}{since})
	_, _, err := c.perform(ctx, http.MethodPost, "/api/sessions/"+id+"/seen", body, performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	return err
}

// SessionMessages is a session's conversation; Unavailable says why it is
// empty (no-transcript, unreadable). ETag is the daemon's tag for it;
// NotModified says the daemon answered 304: the conversation is the one
// that tag was for, and Messages is empty.
type SessionMessages struct {
	Messages    []SessionMessage `json:"messages"`
	Unavailable string           `json:"unavailable,omitempty"`
	ETag        string           `json:"-"`
	NotModified bool             `json:"-"`
}

// SessionMessages reads a session's conversation. etag, when not empty, is
// the ETag of the one the caller holds: while it is still the same, the
// daemon answers 304 with no body. An older daemon sends no ETag
// and always the whole conversation.
func (c *Client) SessionMessages(ctx context.Context, id, etag string) (SessionMessages, error) {
	var result SessionMessages
	if !sessionID.MatchString(id) {
		return result, fmt.Errorf("%w: invalid session id", ErrBadRequest)
	}
	var header http.Header
	options := performOptions{okStatus: map[int]bool{http.StatusNotModified: true}, received: &header}
	if etag != "" {
		options.header = map[string]string{"If-None-Match": etag}
	}
	status, data, err := c.perform(ctx, http.MethodGet, "/api/sessions/"+id+"/messages", nil, options)
	if err != nil {
		return result, err
	}
	if status == http.StatusNotModified {
		if etag == "" {
			return result, fmt.Errorf("%w: 304 without If-None-Match", ErrBadResponse)
		}
		return SessionMessages{ETag: etag, NotModified: true}, nil
	}
	if err := decode(data, &result); err != nil {
		return result, err
	}
	result.ETag = header.Get("ETag")
	return result, nil
}

// SessionMessage is one entry of a session's conversation: what the owner
// said, a reply, or a shell command the agent ran (tool output is left out).
type SessionMessage struct {
	Seq  int    `json:"seq"`
	At   int64  `json:"at"`
	Role string `json:"role"` // owner, agent, command
	Text string `json:"text"`
	// Ref and Images: the owner's pasted images, fetched with SessionImage.
	Ref    string `json:"ref,omitempty"`
	Images int    `json:"images,omitempty"`
}

var imageRef = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// SessionImage is the n-th image the owner pasted into a message (local only).
func (c *Client) SessionImage(ctx context.Context, id, ref string, n int) ([]byte, error) {
	if !sessionID.MatchString(id) || !imageRef.MatchString(ref) || n < 0 || n > 3 {
		return nil, fmt.Errorf("%w: invalid session image", ErrBadRequest)
	}
	_, body, err := c.perform(ctx, http.MethodGet, fmt.Sprintf("/api/sessions/%s/images/%s/%d", id, ref, n), nil, performOptions{accept: "image/*"})
	return body, err
}
