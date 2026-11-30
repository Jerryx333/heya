package heyaapi

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"strconv"
)

// UndoTask confirms the exact turn and tool list shown to the owner. It gives back the owner's words and,
// for a whole turn, their images and files, as a withdrawal does.
func (c *Client) UndoTask(ctx context.Context, id int64, offer TaskUndo) (Withdrawn, error) {
	body, err := json.Marshal(struct {
		Mode      string `json:"mode,omitempty"`
		Request   string `json:"request"`
		Revision  string `json:"revision"`
		Confirmed bool   `json:"confirmed"`
	}{offer.Mode, offer.Request, offer.Revision, true})
	if err != nil {
		return Withdrawn{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/tasks/"+strconv.FormatInt(id, 10)+"/undo", body, performOptions{})
	if err != nil {
		return Withdrawn{}, err
	}
	var result struct {
		Text        *string    `json:"text"`
		Status      string     `json:"status"`
		Attachments []string   `json:"attachments"`
		Files       []FileInfo `json:"files"`
	}
	if err := decode(data, &result); err != nil {
		return Withdrawn{}, err
	}
	if result.Text == nil || result.Status != "idle" {
		return Withdrawn{}, fmt.Errorf("%w: invalid undo reply", ErrBadResponse)
	}
	return Withdrawn{Text: *result.Text, Attachments: result.Attachments, Files: result.Files}, nil
}
