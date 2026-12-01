package heyaapi

import (
	"encoding/json"
	"testing"
)

func TestDispatchActivityOptionalContract(t *testing.T) {
	var status SeatStatusResponse
	raw := `{"dispatches":[{"owner":{"kind":"task","task":909},"state":"running","startedAt":1790000000000,"activity":{"lastAt":1790000010000,"steps":[{"text":"Read guard.ts","at":1790000010000}]}},{"owner":{"kind":"task","task":910},"state":"running","startedAt":1790000000000}]}`
	if err := json.Unmarshal([]byte(raw), &status); err != nil {
		t.Fatal(err)
	}
	if len(status.Dispatches) != 2 {
		t.Fatalf("dispatch count: %d", len(status.Dispatches))
	}
	d := status.Dispatches[0]
	if d.Owner.Task != 909 || d.Activity == nil || d.Activity.LastAt != 1790000010000 || len(d.Activity.Steps) != 1 || d.Activity.Steps[0].Text != "Read guard.ts" || d.Activity.Steps[0].At != 1790000010000 {
		t.Fatalf("activity contract: %+v", d)
	}
	if status.Dispatches[1].Activity != nil {
		t.Fatal("old server must leave activity absent")
	}
}
