package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// Suggest asks the small model how the draft goes on (docs/app-api.md
// 「输入框灰字续写」): the words after the caret, or "" for none. A 503 busy
// means heya has no model for it; that is no error, only no grey text.
func (c *Client) Suggest(ctx context.Context, text string, taskId int64) (string, error) {
	body, _ := json.Marshal(struct {
		Text   string `json:"text"`
		TaskID int64  `json:"taskId,omitempty"`
	}{text, taskId})
	status, data, err := c.perform(ctx, http.MethodPost, "/api/suggest", body,
		performOptions{okStatus: map[int]bool{http.StatusServiceUnavailable: true}})
	if err != nil || status != http.StatusOK {
		return "", err
	}
	var result struct {
		Suffix string `json:"suffix"`
	}
	err = decode(data, &result)
	return result.Suffix, err
}
