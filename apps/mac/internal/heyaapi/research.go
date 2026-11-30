package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

// The Research page's routes (docs/app-api.md「Research（仅本机）」): the
// reports in heya's research-use repository. Like the review routes, the
// daemon answers them only for a Mac App on its own machine.

// ResearchReport is one report as research-use keeps it. Status is "draft"
// or "published"; dates are YYYY-MM-DD; URL is the public address once
// published. Body, the Markdown after the header, comes only with one report.
type ResearchReport struct {
	Slug      string `json:"slug"`
	Title     string `json:"title"`
	Question  string `json:"question"`
	Status    string `json:"status"`
	Created   string `json:"created"`
	Published string `json:"published"`
	Tweet     string `json:"tweet"`
	URL       string `json:"url"`
	Body      string `json:"body,omitempty"`
}

// ResearchSaved is what a save did: Changed is false when nothing differed,
// Deployed that the public site was built and deployed again; Warning is
// "commit" when the change is saved but its git commit failed.
type ResearchSaved struct {
	Report   ResearchReport `json:"report"`
	Changed  bool           `json:"changed"`
	Deployed bool           `json:"deployed"`
	Warning  string         `json:"warning"`
}

// ResearchPublished is what a publish did: the report is on the site, with
// no tweet. Live is false when its page had not shown up by the end of the
// server's check (90 s); it is published all the same. Warning is "commit"
// when its git commit failed.
type ResearchPublished struct {
	OK      bool   `json:"ok"`
	Live    bool   `json:"live"`
	Warning string `json:"warning"`
}

// ResearchTakedown is what an unpublish or a delete did. Deployed says the
// site was deployed again (a draft's delete is not); then Site is what the
// check after found: "gone"; "cached", Cloudflare near heya's machine still
// showing the old page, until Expires (RFC 3339) when known; "unknown", the
// cache not checked; "still-up", the site still served it after 90 s.
// Warning is "commit" when its git commit failed.
type ResearchTakedown struct {
	OK       bool   `json:"ok"`
	Deployed bool   `json:"deployed"`
	Site     string `json:"site"`
	Expires  string `json:"expires"`
	Warning  string `json:"warning"`
}

var researchSlug = regexp.MustCompile(`^[a-z0-9-]{1,100}$`)

func researchPath(slug string) (string, error) {
	if !researchSlug.MatchString(slug) {
		return "", fmt.Errorf("%w: invalid research slug", ErrBadRequest)
	}
	return "/api/research/" + slug, nil
}

// ResearchReports lists the reports, newest first.
func (c *Client) ResearchReports(ctx context.Context) ([]ResearchReport, error) {
	var result struct {
		Reports []ResearchReport `json:"reports"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/research", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result.Reports, err
}

// ResearchReport reads one report with its body.
func (c *Client) ResearchReport(ctx context.Context, slug string) (ResearchReport, error) {
	path, err := researchPath(slug)
	if err != nil {
		return ResearchReport{}, err
	}
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	if err != nil {
		return ResearchReport{}, err
	}
	var out struct {
		Report ResearchReport `json:"report"`
	}
	if err := decode(data, &out); err != nil {
		return ResearchReport{}, err
	}
	if out.Report.Slug != slug {
		return ResearchReport{}, ErrBadResponse
	}
	return out.Report, nil
}

// SaveResearch replaces a report's title, question and body. A published
// one deploys the site again, which can take a minute or two.
func (c *Client) SaveResearch(ctx context.Context, slug, title, question, body string) (ResearchSaved, error) {
	path, err := researchPath(slug)
	if err != nil {
		return ResearchSaved{}, err
	}
	if strings.TrimSpace(title) == "" || strings.TrimSpace(question) == "" {
		return ResearchSaved{}, fmt.Errorf("%w: invalid research report", ErrBadRequest)
	}
	payload, _ := json.Marshal(struct {
		Title    string `json:"title"`
		Question string `json:"question"`
		Body     string `json:"body"`
	}{title, question, body})
	_, data, err := c.perform(ctx, http.MethodPut, path, payload, performOptions{slow: true})
	if err != nil {
		return ResearchSaved{}, err
	}
	var out ResearchSaved
	if err := decode(data, &out); err != nil {
		return ResearchSaved{}, err
	}
	if out.Report.Slug != slug {
		return ResearchSaved{}, ErrBadResponse
	}
	return out, nil
}

// DeleteResearch removes a report and its notes; a published one comes off
// the site too, and the answer says what the site still shows of it.
func (c *Client) DeleteResearch(ctx context.Context, slug string) (ResearchTakedown, error) {
	path, err := researchPath(slug)
	if err != nil {
		return ResearchTakedown{}, err
	}
	return c.researchTakedown(ctx, http.MethodDelete, path)
}

// UnpublishResearch takes a published report off the site, keeping it as a
// draft; the answer says what the site still shows of it.
func (c *Client) UnpublishResearch(ctx context.Context, slug string) (ResearchTakedown, error) {
	path, err := researchPath(slug)
	if err != nil {
		return ResearchTakedown{}, err
	}
	return c.researchTakedown(ctx, http.MethodPost, path+"/unpublish")
}

func (c *Client) researchTakedown(ctx context.Context, method, path string) (ResearchTakedown, error) {
	_, data, err := c.perform(ctx, method, path, nil, performOptions{slow: true})
	if err != nil {
		return ResearchTakedown{}, err
	}
	var out ResearchTakedown
	if err := decode(data, &out); err != nil {
		return ResearchTakedown{}, err
	}
	if !out.OK {
		return ResearchTakedown{}, ErrBadResponse
	}
	return out, nil
}

// PublishResearch puts a draft up on the site, with no tweet: a deploy, then
// a check that its page is up, which can take a few minutes.
func (c *Client) PublishResearch(ctx context.Context, slug string) (ResearchPublished, error) {
	path, err := researchPath(slug)
	if err != nil {
		return ResearchPublished{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPost, path+"/publish", nil, performOptions{slow: true})
	if err != nil {
		return ResearchPublished{}, err
	}
	var out ResearchPublished
	if err := decode(data, &out); err != nil {
		return ResearchPublished{}, err
	}
	if !out.OK {
		return ResearchPublished{}, ErrBadResponse
	}
	return out, nil
}

// StartResearch has heya research question in a task, up to the report's
// preview; it returns the task's ID. The report shows up once the task has
// made it.
func (c *Client) StartResearch(ctx context.Context, question string) (int64, error) {
	question = strings.TrimSpace(question)
	if question == "" {
		return 0, fmt.Errorf("%w: invalid research question", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Question string `json:"question"`
	}{question})
	_, data, err := c.perform(ctx, http.MethodPost, "/api/research", body, performOptions{})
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
		return 0, fmt.Errorf("%w: research reply has no id", ErrBadResponse)
	}
	return out.ID, nil
}
