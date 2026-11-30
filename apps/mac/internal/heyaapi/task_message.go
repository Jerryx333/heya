package heyaapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"encoding/json"
)

// SendTaskMessage sends the owner's words to a running or idle task; reply,
// when not empty, is the Ref of the report they answer (409 reply when gone),
// and quote the part of it they selected, or "".
func (c *Client) SendTaskMessage(ctx context.Context, taskID int64, clientID, text, reply, quote, source string, attachments ...string) (TaskMutation, error) {
	if taskID <= 0 {
		return TaskMutation{}, fmt.Errorf("%w: task id must be positive", ErrBadRequest)
	}
	if !validClientID(clientID) {
		return TaskMutation{}, fmt.Errorf("%w: clientId must be a lower-case UUID v4", ErrBadRequest)
	}
	if !validAttachments(attachments) {
		return TaskMutation{}, fmt.Errorf("%w: invalid attachments", ErrBadRequest)
	}
	body, err := json.Marshal(struct {
		ClientID    string   `json:"clientId"`
		Text        string   `json:"text"`
		Attachments []string `json:"attachments,omitempty"`
		Reply       string   `json:"reply,omitempty"`
		Quote       string   `json:"quote,omitempty"`
		Source      string   `json:"source,omitempty"`
	}{ClientID: clientID, Text: text, Attachments: attachments, Reply: reply, Quote: quote, Source: source})
	if err != nil {
		return TaskMutation{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	status, data, err := c.perform(ctx, http.MethodPost, "/api/tasks/"+strconv.FormatInt(taskID, 10)+"/messages", body,
		performOptions{okStatus: map[int]bool{http.StatusConflict: true}, retryBusy: true})
	if err != nil {
		return TaskMutation{}, err
	}
	if status == http.StatusConflict {
		return taskConflict(data)
	}
	var response SendResponse
	if err := decode(data, &response); err != nil {
		return TaskMutation{}, err
	}
	if response.RequestID == "" {
		return TaskMutation{}, fmt.Errorf("%w: task message reply has no requestId", ErrBadResponse)
	}
	return TaskMutation{RequestID: response.RequestID}, nil
}

func taskConflict(data []byte) (TaskMutation, error) {
	var response struct {
		Error          string `json:"error"`
		Status         string `json:"status"`
		SafeguardCyber bool   `json:"safeguardCyber"`
	}
	if err := decode(data, &response); err != nil {
		return TaskMutation{}, err
	}
	if response.Error == "task-safeguarded" {
		return TaskMutation{}, &Error{Status: http.StatusConflict, Code: response.Error, SafeguardCyber: response.SafeguardCyber}
	}
	if response.Error == "reply" {
		return TaskMutation{}, &Error{Status: http.StatusConflict, Code: response.Error}
	}
	if response.Error != "task-state" || response.Status == "" {
		return TaskMutation{}, fmt.Errorf("%w: unexpected task conflict", ErrBadResponse)
	}
	return TaskMutation{Status: response.Status, Conflict: true}, nil
}
