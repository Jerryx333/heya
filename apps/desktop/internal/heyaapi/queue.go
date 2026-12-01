package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

// Queue is the queue frame (docs/app-api.md「排队与打断」): what waits to go
// into the main session and each open task, and whether ■ paused it.
type Queue struct {
	Main  QueueView            `json:"main"`
	Tasks map[string]QueueView `json:"tasks"`
}

type QueueView struct {
	Paused bool `json:"paused"`
	// Waiting is what it waits on: paused, waking, step or turn;
	// empty from a daemon before it.
	Waiting string      `json:"waiting,omitempty"`
	Items   []QueueItem `json:"items"`
}

// QueueItem is one waiting message. ID is its handle for Withdraw and
// SendNow; From is owner (the owner's words) or heya (the main session's
// follow-up to a task, which cannot be taken back).
type QueueItem struct {
	ID          int64      `json:"id"`
	From        string     `json:"from"`
	Outlet      string     `json:"outlet"`
	ClientID    string     `json:"clientId,omitempty"`
	Text        string     `json:"text"`
	Attachments []string   `json:"attachments"` // images
	Files       []FileInfo `json:"files,omitempty"`
	CreatedAt   int64      `json:"createdAt"`
}

// Task is the view of task id; the zero view when nothing waits.
func (q Queue) Task(id int64) QueueView {
	return q.Tasks[strconv.FormatInt(id, 10)]
}

// Withdrawn is what a withdrawal gives back for the box: the whole text and
// the images, free to be sent again.
type Withdrawn struct {
	Text        string     `json:"text"`
	Attachments []string   `json:"attachments"` // images
	Files       []FileInfo `json:"files,omitempty"`
}

// FileInfo is a non-image attachment as events, the queue and withdrawals list it.
type FileInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// ErrAlreadySent is a queued message that went in before it could be taken
// back or sent now.
var ErrAlreadySent = errors.New("heyaapi: the message already went in")

// InterruptTask is a task's ■: the turn stops, the task stays open and idle.
func (c *Client) InterruptTask(ctx context.Context, id int64) (TaskMutation, error) {
	return c.taskAction(ctx, id, "interrupt")
}

// TaskSeatSwitched is what a task's next turn runs on after SwitchTaskSeat
//; Resume is false when that takes a new session.
type TaskSeatSwitched struct {
	Seat    string  `json:"seat"`
	Model   *string `json:"model"`
	Effort  *string `json:"effort"`
	Changed bool    `json:"changed"`
	Resume  bool    `json:"resume"`
}

// SwitchTaskSeat moves an open task to another seat or tier before its next
// turn; an empty effort takes the seat's.
// model is this task's own model on that seat; left out when empty, as a
// daemon from before  refuses it.
// meteredOK is the owner's yes to a seat billed by use, for this task only; sent only when true, so a
// subscription switch reads as before to an older daemon (which refuses the field with `invalid`).
func (c *Client) SwitchTaskSeat(ctx context.Context, id int64, seat, effort, model string, meteredOK bool) (TaskSeatSwitched, error) {
	payload := map[string]any{"seat": seat}
	if effort != "" {
		payload["effort"] = effort
	}
	if model != "" {
		payload["model"] = model
	}
	if meteredOK {
		payload["meteredOk"] = true
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return TaskSeatSwitched{}, err
	}
	var result TaskSeatSwitched
	_, data, err := c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/seat", id), body, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// TaskSelectionSwitched is a cross-computer exact task's model after SwitchTaskSelection.
type TaskSelectionSwitched struct {
	Selection Selection `json:"selection"`
	Changed   bool      `json:"changed"`
}

// SwitchTaskSelection changes a task another computer runs exactly  on New task's own model
// table: the model and tier are kept here and sent to that computer. A task of this Mac's keeps
// SwitchTaskSeat and its seats. meteredOK: the owner confirmed a model that computer runs only billed by
// use, for this task and this switch only; left out otherwise.
func (c *Client) SwitchTaskSelection(ctx context.Context, id int64, selection Selection, meteredOK bool) (TaskSelectionSwitched, error) {
	payload := map[string]any{"selection": selection}
	if meteredOK {
		payload["meteredOk"] = true
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return TaskSelectionSwitched{}, err
	}
	var result TaskSelectionSwitched
	_, data, err := c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/seat", id), body, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// TaskMoved is where an open task works after MoveTask; Restart is
// true when its session ends before the next turn and a new one starts there.
type TaskMoved struct {
	Cwd     string `json:"cwd"`
	Changed bool   `json:"changed"`
	Restart bool   `json:"restart"`
}

// MoveTask moves an open task on this Mac to another directory; moving it
// to the one heya guessed keeps that one as the owner's.
func (c *Client) MoveTask(ctx context.Context, id int64, cwd string) (TaskMoved, error) {
	body, err := json.Marshal(map[string]string{"cwd": cwd})
	if err != nil {
		return TaskMoved{}, err
	}
	var result TaskMoved
	_, data, err := c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/cwd", id), body, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// Withdraw takes a queued message of the owner's back.
func (c *Client) Withdraw(ctx context.Context, id int64) (Withdrawn, error) {
	var result Withdrawn
	data, err := c.queueCall(ctx, http.MethodDelete, id, "")
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

// SendNow ends the session's pause, interrupting a turn at work, so the queue
// goes in, in its order.
func (c *Client) SendNow(ctx context.Context, id int64) error {
	_, err := c.queueCall(ctx, http.MethodPost, id, "/now")
	return err
}

func (c *Client) queueCall(ctx context.Context, method string, id int64, suffix string) ([]byte, error) {
	if id <= 0 {
		return nil, fmt.Errorf("%w: queue id must be positive", ErrBadRequest)
	}
	status, data, err := c.perform(ctx, method, "/api/queue/"+strconv.FormatInt(id, 10)+suffix, []byte("{}"),
		performOptions{okStatus: map[int]bool{http.StatusConflict: true}})
	if err != nil {
		return nil, err
	}
	if status == http.StatusConflict {
		return nil, ErrAlreadySent
	}
	return data, nil
}

// PreviewTaskSeat asks what SwitchTaskSeat would do ( ⑦, 需求屏 10): every check runs, nothing changes; Resume
// says whether the task carries on its conversation or starts a new one with a handoff. A daemon from before refuses
// the field (`invalid`): the caller goes on without a notice.
func (c *Client) PreviewTaskSeat(ctx context.Context, id int64, seat, effort, model string) (TaskSeatSwitched, error) {
	payload := map[string]any{"seat": seat, "preview": true}
	if effort != "" {
		payload["effort"] = effort
	}
	if model != "" {
		payload["model"] = model
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return TaskSeatSwitched{}, err
	}
	var result TaskSeatSwitched
	_, data, err := c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/seat", id), body, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}

func (c *Client) ResolveForwarded(ctx context.Context, id, action string) (Withdrawn, error) {
	var result Withdrawn
	body, err := json.Marshal(map[string]string{"id": id, "action": action})
	if err != nil {
		return result, err
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/outbox/resolve", body, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}
