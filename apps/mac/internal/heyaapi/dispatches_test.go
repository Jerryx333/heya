package heyaapi

import (
	"encoding/json"
	"testing"
)

func TestDispatchesParse(t *testing.T) {
	var status SeatStatusResponse
	err := json.Unmarshal([]byte(`{"seats":[],"dispatch":{"off":false,"until":null},"dispatches":[
 {"owner":{"kind":"main"},"seat":"codex","repo":"heya","ro":false,"state":"running","startedAt":1000,"timeout":2400},
 {"owner":{"kind":"task","task":47},"seat":"codex-sol","repo":"heya","ro":true,"state":"done","startedAt":1000,"endedAt":121000},
 {"owner":{"kind":"session","session":"public-id"},"seat":"codex","repo":"heya","ro":false,"state":"error","startedAt":1000,"endedAt":121000,"error":"503"}
 ]}`), &status)
	if err != nil {
		t.Fatal(err)
	}
	if len(status.Dispatches) != 3 {
		t.Fatal(status)
	}
	a, b, c := status.Dispatches[0], status.Dispatches[1], status.Dispatches[2]
	if a.Owner.Kind != "main" || a.Timeout == nil || *a.Timeout != 2400 || a.EndedAt != nil ||
		b.Owner.Task != 47 || !b.RO || b.EndedAt == nil || *b.EndedAt != 121000 || b.Timeout != nil ||
		c.Owner.Session != "public-id" || c.Error == nil || *c.Error != "503" {
		t.Fatalf("dispatch fields: %+v", status.Dispatches)
	}
}
