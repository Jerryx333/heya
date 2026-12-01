package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// Highlights is GET /api/highlights (docs/app-api.md「要事页」,):
// what the 要事 page shows in place of the main chat. A heya from before it
// answers 404.
type Highlights struct {
	Pending HighlightsPending `json:"pending"`
	// Digests are today's scheduled results, oldest first.
	Digests []HighlightItem `json:"digests"`
	// Records are the routine jobs' results of the last 7 days, newest first.
	Records []HighlightItem `json:"records"`
}

// HighlightsPending is what waits on the owner: the live alerts (the same as
// the `alerts` frame), alert messages not dealt with yet, newest first, and
// the approvals and questions no task owns, as GET /api/pending lists them.
type HighlightsPending struct {
	Live   []Alert         `json:"live"`
	Alerts []HighlightItem `json:"alerts"`
	Cards  []PendingItem   `json:"cards"`
}

// HighlightItem is one alert, digest or record: its event, its time, the
// scheduled job's name when there is one, its first line and the whole text
// (Markdown), both redacted by heya. The report of a task turn a schedule
// started  has no event: Task is the task it ran in and Ref its
// report, as the task's timeline names it; one that flagged a problem is an
// alert.
type HighlightItem struct {
	EventID   int64    `json:"eventId,omitempty"`
	CreatedAt int64    `json:"createdAt"`
	Title     string   `json:"title,omitempty"`
	Line      string   `json:"line"`
	Text      string   `json:"text"`
	Task      int64    `json:"task,omitempty"`
	Actions   []string `json:"actions,omitempty"`
	Ref       string   `json:"ref,omitempty"`
}

// Key tells entries apart: by their event, or a task's by its report.
func (h HighlightItem) Key() string {
	if h.Ref != "" {
		return h.Ref
	}
	return fmt.Sprintf("event:%d", h.EventID)
}

// Highlights reads GET /api/highlights.
func (c *Client) Highlights(ctx context.Context) (Highlights, error) {
	var result Highlights
	_, data, err := c.perform(ctx, http.MethodGet, "/api/highlights", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// RecheckClaudeAlert asks the background health checker to run now.
func (c *Client) RecheckClaudeAlert(ctx context.Context) error {
	_, _, err := c.perform(ctx, http.MethodPost, "/api/highlights/recheck-claude", nil,
		performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	return err
}

// DismissHighlight is 知道了 on an alert of 待处理: heya lists it no more
// (POST /api/highlights/dismiss, 204; again is 204 too). An alert message by
// its event, a task's scheduled run that flagged a problem  by its
// report's Ref.
func (c *Client) DismissHighlight(ctx context.Context, item HighlightItem) error {
	var body []byte
	switch {
	case item.Ref != "":
		body, _ = json.Marshal(struct {
			Ref string `json:"ref"`
		}{item.Ref})
	case item.EventID > 0:
		body, _ = json.Marshal(struct {
			EventID int64 `json:"eventId"`
		}{item.EventID})
	default:
		return fmt.Errorf("%w: invalid event", ErrBadRequest)
	}
	_, _, err := c.perform(ctx, http.MethodPost, "/api/highlights/dismiss", body, performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	return err
}
