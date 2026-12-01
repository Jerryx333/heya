package heyaapi

import (
	"context"
	"net/http"
)

// TaskLockOptions reads what a new task can be locked to.
func (c *Client) TaskLockOptions(ctx context.Context) (TaskLockOptions, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks/lock", nil, performOptions{})
	if err != nil {
		return TaskLockOptions{}, err
	}
	var response TaskLockOptions
	if err := decode(data, &response); err != nil {
		return TaskLockOptions{}, err
	}
	return response, nil
}
