package main

import (
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

//: a seat switched off in the dispatch switch is greyed 「派单已关」, not 「已暂停」 (// read a switched-off DeepSeek as paused and could not tell why). Only a pause says 已暂停.
func TestSeatOffNoteTellsSwitchedOffFromPaused(t *testing.T) {
	snapshot := appstate.Snapshot{SeatStatus: &heyaapi.SeatStatusResponse{Seats: []heyaapi.SeatStatus{{Name: "off-seat", Disabled: true}, {Name: "on-seat"}}}}
	if got := seatOffNote(snapshot, "off-seat"); got != locales.TaskModelSeatOff() {
		t.Fatalf("switched off = %q", got)
	}
	if got := seatOffNote(snapshot, "on-seat"); got != "" {
		t.Fatalf("on = %q", got)
	}
	str := func(s string) *string { return &s }
	a := &App{}
	choices := a.seatChoices([]heyaapi.Seat{{Name: "off-seat", Label: "DeepSeek", Model: str("deepseek-flash"), CanLead: true}},
		func(heyaapi.Seat) []heyaapi.ModelOption { return nil }, func(name string) string { return seatOffNote(snapshot, name) })
	row := pickModelRow{choices: choices}
	if len(choices) != 1 || !choices[0].off || row.offNote() != locales.TaskModelSeatOff() || !shortOff(row.offNote()) {
		t.Fatalf("menu row = %+v note %q", choices, row.offNote())
	}
	maker := pickMakerRow{models: []pickModelRow{row}}
	if !maker.off() || maker.offNote() != locales.TaskModelSeatOff() {
		t.Fatalf("maker note = %q", maker.offNote())
	}
}
