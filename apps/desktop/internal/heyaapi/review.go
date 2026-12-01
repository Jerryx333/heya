package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// The review page's routes (docs/app-api.md「复盘（仅本机）」). The daemon
// answers them only for a Mac App on its own machine; anything else gets
// 403 local-only.

// Todo is one open item; ClosedAt is 0 and CloseNote empty while it is open.
type Todo struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	Origin    string `json:"origin"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	ClosedAt  int64  `json:"closedAt"`
	CloseNote string `json:"closeNote"`
}
type TodoList struct {
	Items []Todo `json:"items"`
	// Pages is the Review pages beside the core's own that heya has:
	// "research", "github", "toolkit". A heya from before says nothing (nil).
	Pages []string `json:"pages"`
}

// ReviewHit is one owner turn in a day's work digest; Line is where the turn
// starts in that day's file, from 1.
type ReviewHit struct {
	Source  string `json:"source"`
	Date    string `json:"date"`
	Header  string `json:"header"`
	Line    int    `json:"line"`
	Snippet string `json:"snippet"`
}

// ReviewSearch is the hits listed and how many there were before the caps.
type ReviewSearch struct {
	Hits  []ReviewHit `json:"hits"`
	Total int         `json:"total"`
}

// ReviewInfo is the Macs whose work records are collected, and the time of
// day ("HH:MM", heya's time zone) a day's records are collected.
type ReviewInfo struct {
	Machines []string `json:"machines"`
	At       string   `json:"at"`
}

type Project struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Summary   string `json:"summary"`
	Resources string `json:"resources"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
}

// IsLocalOnly says the daemon refused a review route because this App is not
// on its machine (it came through the tunnel).
func IsLocalOnly(err error) bool {
	var e *Error
	return errors.As(err, &e) && e.Status == http.StatusForbidden && e.Code == "local-only"
}

func (c *Client) Todos(ctx context.Context) (TodoList, error) {
	var result TodoList
	_, data, err := c.perform(ctx, http.MethodGet, "/api/todos", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// CloseTodo marks one open item done, with a note on how it was checked.
func (c *Client) CloseTodo(ctx context.Context, id int64, note string) (Todo, error) {
	if id <= 0 || strings.TrimSpace(note) == "" {
		return Todo{}, fmt.Errorf("%w: invalid todo close", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Note string `json:"note"`
	}{note})
	_, data, err := c.perform(ctx, http.MethodPost, "/api/todos/"+strconv.FormatInt(id, 10)+"/close", body, performOptions{})
	if err != nil {
		return Todo{}, err
	}
	var out struct {
		Item Todo `json:"item"`
	}
	if err := decode(data, &out); err != nil {
		return Todo{}, err
	}
	if out.Item.ID != id || out.Item.ClosedAt == 0 {
		return Todo{}, ErrBadResponse
	}
	return out.Item, nil
}

// ReviewInfo reads which Macs the work records come from and when they are
// collected.
func (c *Client) ReviewInfo(ctx context.Context) (ReviewInfo, error) {
	var result ReviewInfo
	_, data, err := c.perform(ctx, http.MethodGet, "/api/review", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// SearchReview searches the work digests of the last days (1 to 3650; 0 is
// the server's 90).
func (c *Client) SearchReview(ctx context.Context, query string, days int) (ReviewSearch, error) {
	if strings.TrimSpace(query) == "" || days < 0 || days > 3650 {
		return ReviewSearch{}, fmt.Errorf("%w: invalid review search", ErrBadRequest)
	}
	path := "/api/review/search?q=" + url.QueryEscape(query)
	if days > 0 {
		path += "&days=" + strconv.Itoa(days)
	}
	var result ReviewSearch
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// Projects lists the project cards, or with a query the best five.
func (c *Client) Projects(ctx context.Context, query string) ([]Project, error) {
	path := "/api/projects"
	if query != "" {
		path += "?q=" + url.QueryEscape(query)
	}
	var result struct {
		Projects []Project `json:"projects"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result.Projects, err
}

// SaveProject replaces the card at project.Path whole (or adds it); the
// server keeps when it was first written.
func (c *Client) SaveProject(ctx context.Context, project Project) (Project, error) {
	body, _ := json.Marshal(struct {
		Path      string `json:"path"`
		Name      string `json:"name"`
		Summary   string `json:"summary"`
		Resources string `json:"resources"`
	}{project.Path, project.Name, project.Summary, project.Resources})
	_, data, err := c.perform(ctx, http.MethodPut, "/api/projects", body, performOptions{})
	if err != nil {
		return Project{}, err
	}
	var out struct {
		Project Project `json:"project"`
	}
	if err := decode(data, &out); err != nil {
		return Project{}, err
	}
	if out.Project.Path == "" {
		return Project{}, ErrBadResponse
	}
	return out.Project, nil
}

// DescribeProject has heya read the folder at path (absolute or ~/…) and write
// its card: it starts a task and returns the task's ID. An empty name is the
// folder's (again: the card's). again rewrites the card at path instead.
func (c *Client) DescribeProject(ctx context.Context, path, name string, again bool) (int64, error) {
	path, name = strings.TrimSpace(path), strings.TrimSpace(name)
	if path == "" {
		return 0, fmt.Errorf("%w: invalid project path", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Path  string `json:"path"`
		Name  string `json:"name,omitempty"`
		Again bool   `json:"again,omitempty"`
	}{path, name, again})
	_, data, err := c.perform(ctx, http.MethodPost, "/api/projects/describe", body, performOptions{})
	if err != nil {
		return 0, err
	}
	var out struct {
		ID int64 `json:"id"`
	}
	if err := decode(data, &out); err != nil {
		return 0, err
	}
	if out.ID <= 0 {
		return 0, fmt.Errorf("%w: describe reply has no id", ErrBadResponse)
	}
	return out.ID, nil
}

// DeleteProject removes the card at path; the path goes in the query, as it
// has slashes and a tilde.
func (c *Client) DeleteProject(ctx context.Context, path string) error {
	if strings.TrimSpace(path) == "" {
		return fmt.Errorf("%w: invalid project path", ErrBadRequest)
	}
	_, _, err := c.perform(ctx, http.MethodDelete, "/api/projects?path="+url.QueryEscape(path), nil, performOptions{})
	return err
}
