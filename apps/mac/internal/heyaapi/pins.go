package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// PinTask pins a task to the top of the list, or unpins it, for every
// device (PUT /api/tasks/<id>/pin). A heya from before it answers 404.
func (c *Client) PinTask(ctx context.Context, id int64, pinned bool) error {
	return c.markTask(ctx, id, "pin", "pinned", pinned)
}

// LaterTask keeps a task for later, under Later, or takes it out, for every
// device (PUT /api/tasks/<id>/later). A heya from before it answers 404.
func (c *Client) LaterTask(ctx context.Context, id int64, later bool) error {
	return c.markTask(ctx, id, "later", "later", later)
}

func (c *Client) markTask(ctx context.Context, id int64, sub, field string, on bool) error {
	if id <= 0 {
		return fmt.Errorf("%w: invalid task", ErrBadRequest)
	}
	body, _ := json.Marshal(map[string]bool{field: on})
	_, _, err := c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/%s", id, sub), body, performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	return err
}
