package main

import (
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func TestApprovalCardWithoutPayloadShowsTask(t *testing.T) {
	task := int64(42)
	card := appstate.Card{PendingItem: heyaapi.PendingItem{Target: "approval", Task: &task}}
	want := locales.FormatTask("42")
	if got := cardSource(card); got != want {
		t.Errorf("card source = %q, want %q", got, want)
	}
	if got := cardHeading(card); got != want {
		t.Errorf("card heading = %q, want %q", got, want)
	}
}
