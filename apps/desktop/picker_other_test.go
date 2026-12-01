package main

import "testing"

// TestPickerOtherIsNotAll: models whose maker is not told are grouped as
// 其他 under a key of their own, so choosing it does not light 全部 too
// ( 细节普查: "" was both).
func TestPickerOtherIsNotAll(t *testing.T) {
	makers := pickRows([]pickChoice{
		{maker: "anthropic", makerLabel: "Anthropic", name: "Opus 5.5"},
		{maker: "", makerLabel: "其他", name: "Mystery"},
	})
	if len(makers) != 2 || makers[1].maker == "" || makers[1].maker != pickerOtherMaker || makers[1].label != "其他" {
		t.Fatalf("groups %+v", makers)
	}
	if pickerSection(makers[1].models[0]) != pickerOtherMaker {
		t.Fatalf("row's group %q", pickerSection(makers[1].models[0]))
	}
}
