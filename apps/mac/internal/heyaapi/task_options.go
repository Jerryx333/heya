package heyaapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
)

type ModelRef struct {
	NS string `json:"ns"`
	ID string `json:"id"`
}
type Selection struct {
	Model  ModelRef `json:"model"`
	Effort *string  `json:"effort"`
}
type TaskOptionModel struct {
	Choice    string    `json:"choice"`
	Selection ModelRef  `json:"selection"`
	Label     string    `json:"label"`
	Maker     *string   `json:"maker"`
	Efforts   []*string `json:"efforts"`
	Local     *string   `json:"local"`
	// ContextWindow: tokens it reads at once, nil where no source says or the heya is older.
	ContextWindow *int `json:"contextWindow"`
	// Sources: the Agent · 供应商 this computer leads it on, the one Auto takes first first;
	// nil for a model only another computer offers, or an older heya.
	Sources []TaskOptionSource `json:"sources"`
}

// TaskOptionSource is one Agent · 供应商 a model runs on here, and how it bills (a cell's billing words).
type TaskOptionSource struct {
	Label   string `json:"label"`
	Billing string `json:"billing"`
}
type TaskOptionComputer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Self bool   `json:"self"`
}
type TaskCell struct {
	Choice   string  `json:"choice"`
	Effort   *string `json:"effort"`
	Computer string  `json:"computer"`
	State    string  `json:"state"`
	Why      string  `json:"why"`
	Billing  string  `json:"billing"`
	// Tool is, for why "cannot-lead", the tool the model is only in, as Settings names it.
	Tool string `json:"tool"`
}
type TaskOptions struct {
	Models    []TaskOptionModel    `json:"models"`
	Computers []TaskOptionComputer `json:"computers"`
	Cells     []TaskCell           `json:"cells"`
}

func (c *Client) TaskOptions(ctx context.Context, query url.Values) (TaskOptions, error) {
	path := "/api/task-options"
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	// A heya with no model directory (seats only), has no table: no models, the old seat menu.
	var failure *Error
	if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
		return TaskOptions{}, nil
	}
	if err != nil {
		return TaskOptions{}, err
	}
	var result TaskOptions
	err = decode(data, &result)
	return result, err
}

// Cell is the server's conclusion for either picker. Auto only accepts ready cells.
func (o TaskOptions) Cell(choice, effort, computer string) TaskCell {
	var first *TaskCell
	for _, c := range o.Cells {
		if c.Choice != choice || derefEffort(c.Effort) != effort || computer != "" && c.Computer != computer {
			continue
		}
		if computer != "" || c.State == "ready" {
			return c
		}
		// On Auto with nowhere to run it, the computer that has the model says the real why
		// (锁定任务只能在这台运行), not the one that lacks it.
		if first == nil || first.Why == "model-missing" && c.Why != "model-missing" {
			v := c
			first = &v
		}
	}
	if first != nil {
		return *first
	}
	return TaskCell{Choice: choice, Computer: computer, State: "blocked", Why: "model-missing"}
}
func derefEffort(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// MeteredHost is where Auto would go if metered were allowed: Auto never picks
// metered by itself, so the menu pins the task there and the send still asks.
func (o TaskOptions) MeteredHost(choice, effort string) (TaskOptionComputer, bool) {
	var found TaskOptionComputer
	ok := false
	for _, computer := range o.Computers {
		if o.Cell(choice, effort, computer.ID).State != "metered-consent" {
			continue
		}
		if !ok || computer.Self {
			found, ok = computer, true
		}
	}
	return found, ok
}
