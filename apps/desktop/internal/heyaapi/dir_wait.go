package heyaapi

import (
	"context"
	"fmt"
)

// TaskDirWait is what a task waits for before its next turn:
// another task, or a write dispatch aiw runs, changes the same work tree now.
type TaskDirWait struct {
	Dir    string        `json:"dir"`   // the work tree's root
	Since  int64         `json:"since"` // when the wait began, ms
	Holder TaskDirHolder `json:"holder"`
}

// TaskDirHolder is who has the directory: Kind "task" (Queued when that task
// is itself waiting, ahead of this one) or "aiw" (a dispatch to Seat).
type TaskDirHolder struct {
	Kind   string `json:"kind"`
	Task   int64  `json:"task,omitempty"`
	Title  string `json:"title,omitempty"`
	Queued bool   `json:"queued,omitempty"`
	// Background: that task's turn is over, but work it left running goes on.
	Background bool   `json:"background,omitempty"`
	Seat       string `json:"seat,omitempty"`
}

// TaskAction is a task's interrupt (its ■) or go: POST /api/tasks/<id>/go lets
// a task waiting for its directory go ahead now (Heya's 放行).
func (c *Client) TaskAction(ctx context.Context, id int64, action string) (TaskMutation, error) {
	if action != "interrupt" && action != "go" && action != "done" {
		return TaskMutation{}, fmt.Errorf("%w: unknown task action", ErrBadRequest)
	}
	return c.taskAction(ctx, id, action)
}
