package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

type AutopilotGrant struct {
	ID      int64  `json:"id"`
	TaskID  int64  `json:"taskId"`
	At      int64  `json:"at"`
	Kind    string `json:"kind"`
	Summary string `json:"summary"`
}

type TaskAutopilot struct {
	Enabled  bool             `json:"enabled"`
	Editable bool             `json:"editable"`
	Grants   []AutopilotGrant `json:"grants"`
}

type AutopilotItem struct {
	TaskID   int64  `json:"taskId"`
	Title    string `json:"title"`
	Why      string `json:"why"`
	Evidence string `json:"evidence"`
}

type AutopilotReport struct {
	Date    string           `json:"date"`
	Done    []AutopilotItem  `json:"done"`
	Granted []AutopilotGrant `json:"granted"`
	Held    []AutopilotItem  `json:"held"`
	Failed  []AutopilotItem  `json:"failed"`
}

type AutopilotCloseResult struct {
	ID  int64  `json:"id"`
	Why string `json:"why"`
}

func (c *Client) SetTaskAutopilot(ctx context.Context, id int64, enabled bool) error {
	body, err := json.Marshal(map[string]bool{"enabled": enabled})
	if err != nil {
		return err
	}
	_, _, err = c.perform(ctx, http.MethodPut, fmt.Sprintf("/api/tasks/%d/autopilot", id), body, performOptions{})
	return err
}

func (c *Client) AutopilotReport(ctx context.Context) (*AutopilotReport, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/autopilot/report", nil, performOptions{})
	var response struct {
		Report *AutopilotReport `json:"report"`
	}
	if err == nil {
		err = json.Unmarshal(data, &response)
	}
	return response.Report, err
}

func (c *Client) CloseAutopilotTasks(ctx context.Context, date string, ids []int64) ([]AutopilotCloseResult, error) {
	body, err := json.Marshal(struct {
		Date string  `json:"date"`
		IDs  []int64 `json:"ids"`
	}{date, ids})
	if err != nil {
		return nil, err
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/autopilot/report", body, performOptions{})
	var response struct {
		Results []AutopilotCloseResult `json:"results"`
	}
	if err == nil {
		err = json.Unmarshal(data, &response)
	}
	return response.Results, err
}
