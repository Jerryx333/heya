package appstate

import (
	"context"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// 工作单 228 C: a heya from before  answers a switch carrying meteredOk with 400 invalid; the Mac says Heya's
// background is too old and to update it, only when this switch carried the yes.
func TestMeteredSwitchOnOldBackendSaysUpdate(t *testing.T) {
	api := &fakeAPI{modelSwitchErr: &heyaapi.Error{Status: 400, Code: "invalid"}}
	state := newTestState(t, api)
	ctx := context.Background()
	old := locales.Text(locales.Message("taskMeteredOldBackend"))
	if old == "" || old == "taskMeteredOldBackend" {
		t.Fatalf("no words for taskMeteredOldBackend: %q", old)
	}
	seat := func(m bool) error { return state.SwitchTaskSeat(ctx, 1, "api", "", "", m) }
	selection := func(m bool) error { return state.SwitchTaskSelection(ctx, 1, heyaapi.Selection{}, m) }
	cases := []struct {
		name    string
		run     func(bool) error
		metered bool
	}{
		{"seat with yes", seat, true},
		{"seat without yes", seat, false},
		{"selection with yes", selection, true},
		{"selection without yes", selection, false},
	}
	for _, c := range cases {
		if err := c.run(c.metered); err == nil {
			t.Fatalf("%s: want the error back", c.name)
		}
		if got := state.Snapshot().TaskError; (got == old) != c.metered || got == "" {
			t.Fatalf("%s: TaskError = %q", c.name, got)
		}
	}
	// Another refusal with the yes keeps its own words.
	api.mu.Lock()
	api.modelSwitchErr = &heyaapi.Error{Status: 400, Code: "seat-disabled"}
	api.mu.Unlock()
	_ = seat(true)
	if got := state.Snapshot().TaskError; got == old || got == "" {
		t.Fatalf("seat-disabled: TaskError = %q", got)
	}
}
