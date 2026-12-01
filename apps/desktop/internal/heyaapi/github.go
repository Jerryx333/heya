package heyaapi

import (
	"context"
	"net/http"
)

// GitHubDay is one day of heya's GitHub picks (docs/app-api.md「GitHub 每日精选」):
// the date of the scheduled job, heya's reply as Markdown, when it was sent
// (Unix milliseconds) and a few sentences on each repository by owner/repo,
// for the days the job wrote them.
type GitHubDay struct {
	Date      string            `json:"date"`
	Text      string            `json:"text"`
	CreatedAt int64             `json:"createdAt"`
	Intros    map[string]string `json:"intros,omitempty"`
}

// GitHubDaily reads the picks of the last days, newest first.
func (c *Client) GitHubDaily(ctx context.Context) ([]GitHubDay, error) {
	var result struct {
		Days []GitHubDay `json:"days"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/github-daily", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result.Days, err
}
