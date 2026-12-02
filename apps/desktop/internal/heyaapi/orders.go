package heyaapi

import (
	"context"
	"fmt"
	"net/http"
)

// TaskOrder is the current version of one work order, supplied in task detail.
type TaskOrder struct {
	ID      int64  `json:"id"`
	Version int    `json:"version"`
	Doing   string `json:"doing"`
	Risk    string `json:"risk"`
	Body    string `json:"body"`
	// Seat/Status/Review are the short state for the folded line. Old
	// daemons omit them; an empty field just leaves that part of the line out.
	Seat   string         `json:"seat"`
	Status string         `json:"status"`
	Review string         `json:"review"`
	Runs   []TaskOrderRun `json:"runs"`
}

type TaskOrderRun struct {
	ID              int64  `json:"id"`
	Version         int    `json:"version"`
	Seat            string `json:"seat"`
	Review          int    `json:"review"`
	Result          string `json:"result"`
	ArtifactVersion string `json:"artifactVersion"`
	ArtifactReason  string `json:"artifactReason"`
}

type HandsOffEvent struct {
	At     int64  `json:"at"`
	Reason string `json:"reason"`
	Detail string `json:"detail"`
}

type OrderRunView struct {
	ID              int64  `json:"id"`
	Seat            string `json:"seat"`
	StartedAt       *int64 `json:"startedAt"`
	EndedAt         *int64 `json:"endedAt"`
	DurationMS      *int64 `json:"durationMs"`
	Status          string `json:"status"`
	Notice          string `json:"notice"`
	ExitCode        *int   `json:"exitCode"`
	DiagnosticLines *int   `json:"diagnosticLines"`
}

type OrderRunEntry struct {
	At   *int64 `json:"at"`
	Kind string `json:"kind"`
	Text string `json:"text"`
}

type OrderRunTimeline struct {
	Source  string          `json:"source"`
	Entries []OrderRunEntry `json:"entries"`
}

type OrderRunRecords struct {
	Runs     []OrderRunView    `json:"runs"`
	Notice   string            `json:"notice"`
	Timeline *OrderRunTimeline `json:"timeline"`
}

func (c *Client) OrderRuns(ctx context.Context, task, order, run int64) (OrderRunRecords, error) {
	path := fmt.Sprintf("/api/tasks/%d/orderruns?order=%d", task, order)
	if run > 0 {
		path += fmt.Sprintf("&run=%d", run)
	}
	var result OrderRunRecords
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	if err != nil {
		return result, err
	}
	err = decode(data, &result)
	return result, err
}
