package heyaapi

import (
	"context"
	"net/http"
)

// Toolkit is the last daily check of the owner's tool family on each Mac
// (docs/app-api.md「全家桶」): use status and use upgrade --check, read
// by heya; nothing is upgraded. Times are Unix milliseconds; CheckedAt is 0
// before the first check.
type Toolkit struct {
	CheckedAt int64            `json:"checkedAt"`
	Machines  []ToolkitMachine `json:"machines"`
	Tools     []ToolkitTool    `json:"tools"`
}

// ToolkitMachine is one Mac: when it last answered (0 never), its use
// version, and when the last try failed with which error.
type ToolkitMachine struct {
	Name      string `json:"name"`
	CheckedAt int64  `json:"checkedAt"`
	Manager   string `json:"manager,omitempty"`
	TriedAt   int64  `json:"triedAt,omitempty"`
	Error     string `json:"error,omitempty"`
}

// ToolkitTool is one tool, its cell by machine name; a machine without the
// tool has none.
type ToolkitTool struct {
	Name  string                 `json:"name"`
	Cells map[string]ToolkitCell `json:"cells"`
}

// ToolkitCell is a tool on one Mac. State is current, behind, pinned,
// manual, failed or unknown; Version is "" when the tool does not say.
// Pinned is the owner's note on a build held at their own fork.
type ToolkitCell struct {
	Version string       `json:"version"`
	State   string       `json:"state"`
	Latest  string       `json:"latest,omitempty"`
	Pinned  string       `json:"pinned,omitempty"`
	Note    string       `json:"note,omitempty"`
	Fork    *ToolkitFork `json:"fork,omitempty"`
}

// ToolkitFork is the fork repository use-family merges from upstream.
type ToolkitFork struct {
	State  string `json:"state"`
	Behind int    `json:"behind,omitempty"`
	Latest string `json:"latest,omitempty"`
	Note   string `json:"note,omitempty"`
}

// Upgrades is how many tools and forks have something newer.
func (t Toolkit) Upgrades() int {
	n := 0
	for _, tool := range t.Tools {
		for _, cell := range tool.Cells {
			if cell.State == "behind" {
				n++
			}
			if cell.Fork != nil && cell.Fork.State == "behind" {
				n++
			}
		}
	}
	return n
}

// Toolkit reads GET /api/toolkit.
func (c *Client) Toolkit(ctx context.Context) (Toolkit, error) {
	var result Toolkit
	_, data, err := c.perform(ctx, http.MethodGet, "/api/toolkit", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	return result, err
}
