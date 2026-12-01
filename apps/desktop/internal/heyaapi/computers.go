package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// Computers is GET /api/computers (docs/app-api.md「电脑」): the
// owner's other computers under the same account, not this one. A heya from
// before it answers 404.
type Computers struct {
	Computers []Computer `json:"computers"`
	// Self names the computer heya runs on, for New task's 电脑.
	Self *ComputerSelf `json:"self,omitempty"`
}

// ComputerSelf is the computer heya runs on.
type ComputerSelf struct {
	Name string `json:"name"`
}

// Computer is one other computer. Mode is "peer" (heya reads its state through
// the relay), "ssh" (the old way, not read) or "off" (not used). Without a
// Reading, Error says why: "unreachable", "no-support" (an older heya there)
// or "key-changed" (its key is not the one first seen).
type Computer struct {
	Compatibility string           `json:"compatibility,omitempty"`
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Mode          string           `json:"mode"`
	LastOk        int64            `json:"lastOk,omitempty"`
	Error         string           `json:"error,omitempty"`
	Reading       *ComputerReading `json:"reading,omitempty"`
}

// ComputerReading is the last state heya read from that computer.
type ComputerReading struct {
	ReceivedAt int64          `json:"receivedAt"`
	Status     ComputerStatus `json:"status"`
}

// ComputerStatus is what the computer said of itself: CPUIdle from 0 to 1,
// MemPressure 1 (fine) to 4, Capacity the tasks it takes and Running those it
// runs now.
type ComputerStatus struct {
	Cores       int             `json:"cores"`
	CPUIdle     float64         `json:"cpuIdle"`
	MemFreeMiB  int64           `json:"memFreeMiB"`
	MemTotalMiB int64           `json:"memTotalMiB"`
	MemPressure int             `json:"memPressure"`
	UserActive  bool            `json:"userActive"`
	OnBattery   bool            `json:"onBattery"`
	Capacity    *int            `json:"capacity"` // nil: no fixed number, load alone decides
	Running     int             `json:"running"`
	Agents      []ComputerAgent `json:"agents"`
	Features    []string        `json:"features"` // what that heya can take, e.g. "pause-sync-v1"
}

// ComputerAgent is a coding agent there: Kind "claude" or "codex", Ready
// true, false or "unknown" as heya sent it (read it with State).
type ComputerAgent struct {
	Kind  string          `json:"kind"`
	Ready json.RawMessage `json:"ready"`
}

// State is "ready", "not-ready" or "unknown" (also for anything else).
func (a ComputerAgent) State() string {
	switch string(a.Ready) {
	case "true":
		return "ready"
	case "false":
		return "not-ready"
	}
	return "unknown"
}

// TaskComputer is on a task moved to another computer (GET /api/tasks): the
// computer's name, Quiet after 60 seconds without contact, and the last contact
// in milliseconds when quiet and known.
type TaskComputer struct {
	Name       string `json:"name"`
	Quiet      bool   `json:"quiet"`
	QuietSince int64  `json:"quietSince,omitempty"`
}

// Computers reads GET /api/computers.
func (c *Client) Computers(ctx context.Context) (Computers, error) {
	var result Computers
	_, data, err := c.perform(ctx, http.MethodGet, "/api/computers", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}
