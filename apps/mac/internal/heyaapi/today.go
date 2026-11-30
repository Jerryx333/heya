package heyaapi

import (
	"context"
	"net/http"
)

// TodayView follows docs/app-api.md: timestamps and durations are milliseconds.
type TodayView struct {
	UpdatedAt  int64          `json:"updatedAt"`
	From       int64          `json:"from"`
	To         int64          `json:"to"`
	Rings      []TodayRing    `json:"rings"`
	Levels     []float64      `json:"levels"`
	Busiest    *TodayBusiest  `json:"busiest"`
	Heya       TodayHeya      `json:"heya"`
	Agents     []TodayAgent   `json:"agents"`
	AgentCount int            `json:"agentCount"`
	Results    TodayResults   `json:"results"`
	Complete   bool           `json:"complete"`
	Issues     []string       `json:"issues"`
	Machines   []TodayMachine `json:"machines"`
}
type TodayRing struct {
	Key        string    `json:"key"`
	Name       string    `json:"name"`
	Cells      []float64 `json:"cells"`
	Wait       []float64 `json:"wait,omitempty"`
	Tasks      [][]int64 `json:"tasks"`
	OtherTasks []int     `json:"otherTasks,omitempty"`
}
type TodayBusiest struct {
	Cell int     `json:"cell"`
	Ms   float64 `json:"ms"`
}
type TodayHeya struct {
	WorkMs         float64 `json:"workMs"`
	WaitAgentMs    float64 `json:"waitAgentMs"`
	WaitApprovalMs float64 `json:"waitApprovalMs"`
	Tasks          []int64 `json:"tasks"`
	OtherTasks     int     `json:"otherTasks"`
	Main           bool    `json:"main"`
}
type TodayAgent struct {
	Key     string  `json:"key"`
	Name    string  `json:"name"`
	Ms      float64 `json:"ms"`
	Runs    int     `json:"runs"`
	Running int     `json:"running"`
}
type TodayResults struct {
	Done       int          `json:"done"`
	Partial    int          `json:"partial"`
	NotStarted int          `json:"notStarted"`
	Unknown    int          `json:"unknown"`
	Running    int          `json:"running"`
	Reasons    TodayReasons `json:"reasons"`
}
type TodayReasons struct {
	Quota   int `json:"quota"`
	Network int `json:"network"`
	Other   int `json:"other"`
}
type TodayMachine struct {
	Name string `json:"name"`
	OK   bool   `json:"ok"`
	AsOf int64  `json:"asOf"`
	Why  string `json:"why,omitempty"` // pending（首次拉取中）、offline、unsupported 或 clock
}

func (c *Client) Today(ctx context.Context) (TodayView, error) {
	var result TodayView
	_, data, err := c.perform(ctx, http.MethodGet, "/app/today", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}
