package heyaapi

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// SearchHit is one match of GET /api/search: words in the main chat
// (Kind chat: ID is the event, Who owner or heya) or an entry of a task's
// timeline (Kind task: Task, its Title, and Who the entry's kind). Text is
// the match on one line, cut around it.
type SearchHit struct {
	Kind   string `json:"kind"`
	ID     int64  `json:"id,omitempty"`
	Task   int64  `json:"task,omitempty"`
	Title  string `json:"title,omitempty"`
	Status string `json:"status,omitempty"` // Task state; absent with older daemons.
	Dir    string `json:"dir,omitempty"`
	At     int64  `json:"at"`
	Who    string `json:"who"`
	Text   string `json:"text"`
}

// AppSearch is the newest hits and how many matched in all.
type AppSearch struct {
	Hits  []SearchHit `json:"hits"`
	Total int         `json:"total"`
}

// Search searches the main chat as far back as heya keeps it and every task's
// whole timeline.
func (c *Client) Search(ctx context.Context, query string) (AppSearch, error) {
	if strings.TrimSpace(query) == "" || len([]rune(query)) > 200 {
		return AppSearch{}, fmt.Errorf("%w: invalid search", ErrBadRequest)
	}
	var result AppSearch
	_, data, err := c.perform(ctx, http.MethodGet, "/api/search?q="+url.QueryEscape(query), nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// TaskFrom is Task with its timeline from the entry at from on, when that is
// older than the last 50: a search result opens it.
func (c *Client) TaskFrom(ctx context.Context, id, from int64) (TaskDetail, error) {
	if id <= 0 || from < 0 {
		return TaskDetail{}, fmt.Errorf("%w: invalid task", ErrBadRequest)
	}
	var detail TaskDetail
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks/"+strconv.FormatInt(id, 10)+"?from="+strconv.FormatInt(from, 10), nil, taskDetailOptions())
	if err == nil {
		err = decode(data, &detail)
	}
	return detail, err
}

func taskDetailOptions() performOptions {
	return performOptions{header: map[string]string{"X-Heya-Task-Actions": "mac"}}
}
