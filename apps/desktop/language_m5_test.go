package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestM5PairingFailureChangesLanguage(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	// An invalid pairing is retained before the language changes.
	_ = h.a.state.Pair(context.Background(), "invalid", "Test Mac")
	tt := ui.NewTester(func(c *ui.Context) { h.a.pairingView(c, h.a.state.Snapshot()) }, 1120, 760)
	showLanguage(t, tt, "en")
	if !tt.HasText("The connection details are invalid. Try again.") {
		t.Fatalf("English pairing error missing: %q", tt.Texts())
	}
	if tt.HasText("收到的连接信息无效，请重试") {
		t.Fatal("pairing error stayed Chinese")
	}
	showLanguage(t, tt, "zh-Hans")
	if !tt.HasText("收到的连接信息无效，请重试") {
		t.Fatal("pairing error did not change back")
	}
}

func TestM5HighlightsFailureChangesLanguage(t *testing.T) {
	api := &testAPI{highlights: testHighlights{err: &heyaapi.Error{Status: 503}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectHighlights()
	h.a.state.RefreshHighlights(context.Background())
	tt := h.main(t)
	showLanguage(t, tt, "en")
	const english = "Couldn’t load highlights" // an errorRow: its title, then the words
	if !tt.HasText(english) || !tt.HasText("Heya is busy. Try again shortly.") {
		t.Fatalf("English highlights error missing: %q", tt.Texts())
	}
	if tt.HasText("没读到要事") || tt.HasText("Heya 正忙，稍后再试") {
		t.Fatal("highlights error stayed Chinese")
	}
}
