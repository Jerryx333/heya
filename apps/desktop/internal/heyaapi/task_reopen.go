package heyaapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
)

// TaskReopened is the answer to reopening a closed or stopped task.
// Resumed is nil when the task was open already; false means heya could not
// go on with the task's old conversation and Note says so in one line. With
// Conflict, Note (when set) is why it was not reopened.
type TaskReopened struct {
	Status   string
	Resumed  *bool
	Note     string
	Conflict bool
}

// ReopenTask opens a closed or stopped task again (POST /api/tasks/:id/reopen).
// A task still closing or stopping comes back as a Conflict with its status.
func (c *Client) ReopenTask(ctx context.Context, id int64) (TaskReopened, error) {
	if id <= 0 {
		return TaskReopened{}, fmt.Errorf("%w: task id must be positive", ErrBadRequest)
	}
	status, data, err := c.perform(ctx, http.MethodPost, "/api/tasks/"+strconv.FormatInt(id, 10)+"/reopen", []byte("{}"),
		performOptions{okStatus: map[int]bool{http.StatusConflict: true}})
	if err != nil {
		return TaskReopened{}, err
	}
	if status == http.StatusConflict {
		conflict, err := taskConflict(data)
		// A refusal may say why in words (its model cannot run on this computer): Note carries it.
		var said struct {
			Note string `json:"note"`
		}
		_ = decode(data, &said)
		return TaskReopened{Status: conflict.Status, Conflict: conflict.Conflict, Note: said.Note}, err
	}
	var response struct {
		Status  string `json:"status"`
		Resumed *bool  `json:"resumed"`
		Note    string `json:"note"`
	}
	if err := decode(data, &response); err != nil {
		return TaskReopened{}, err
	}
	if response.Status == "" {
		return TaskReopened{}, fmt.Errorf("%w: task reply has no status", ErrBadResponse)
	}
	return TaskReopened{Status: response.Status, Resumed: response.Resumed, Note: response.Note}, nil
}
