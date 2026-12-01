package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// TestAssistantNameDefaults: with nothing saved, the name is "Heya" and every
// byline the assistant owns shows it.
func TestAssistantNameDefaults(t *testing.T) {
	assistantName = "Heya"
	if got := assistantNameText(); got != "Heya" {
		t.Fatalf("default name = %q", got)
	}
	if got := timelineLabel("report"); got != "Heya" {
		t.Fatalf("report byline = %q", got)
	}
	if got := timelineLabel("heya"); got != "Heya" {
		t.Fatalf("heya byline = %q", got)
	}
	if got := cardSource(sampleCard()); got != "Heya" {
		t.Fatalf("card source = %q", got)
	}
	if got := cardKind(heyaapi.Event{Type: "question"}); got != locales.ChatQuestion("Heya") {
		t.Fatalf("chat card kind = %q", got)
	}
}

// TestAssistantNameValidation: a name is one line, at most 40 Unicode runes,
// no control characters; blank resets to "Heya".
func TestAssistantNameValidation(t *testing.T) {
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{"", "Heya", false},
		{"   ", "Heya", false},
		{"Heya", "Heya", false},
		{"小助手", "小助手", false},
		{"a　b", "a　b", false}, // ideographic space is not a control character
		{strings.Repeat("x", 40), strings.Repeat("x", 40), false},
		{strings.Repeat("x", 41), "", true}, // over 40 runes
		{"a\nb", "", true},                  // line break
		{"a\rb", "", true},                  // carriage return
		{"a\tb", "", true},                  // tab is a control character
		{"a\x01b", "", true},                // embedded control
		{"\nAlice", "", true},
		{"A\u202eB", "", true},
		{"A\u2028B", "", true},
		{strings.Repeat("😀", 40), strings.Repeat("😀", 40), false},
	}
	for _, c := range cases {
		got, err := validAssistantName(c.raw)
		if c.wantErr {
			if err == nil {
				t.Errorf("validAssistantName(%q) = %q, want error", c.raw, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("validAssistantName(%q) error: %v", c.raw, err)
			continue
		}
		if got != c.want {
			t.Errorf("validAssistantName(%q) = %q, want %q", c.raw, got, c.want)
		}
	}
}

// TestAssistantNameSaveShowsAndPersists: saving a name applies it at once,
// reuses the same value across the assistant's own messages, keeps it in the
// local file, and leaves the app's name and connection alone.
func TestAssistantNameSaveShowsAndPersists(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	// Tall enough that the assistant-name row below the colors is in view.
	tt := ui.NewTester(h.a.settingsView, 900, 1500)
	tt.Frame()
	mustLabel(t, tt, locales.AssistantName())

	h.a.assistantNameDraft = "小助手"
	mustClick(t, tt, locales.CommonSave())
	tt.Frame()

	if got := assistantNameText(); got != "小助手" {
		t.Fatalf("name not applied: %q", got)
	}
	if h.a.assistantNameError != "" {
		t.Fatalf("unexpected error: %q", h.a.assistantNameError)
	}
	if h.a.assistantNameSaved != locales.AssistantNameSaved() {
		t.Fatalf("not marked saved: %q", h.a.assistantNameSaved)
	}
	// The same value is reused everywhere the assistant signs a message.
	if got := timelineLabel("report"); got != "小助手" {
		t.Fatalf("report byline = %q", got)
	}
	if got := timelineLabel("heya"); got != "小助手" {
		t.Fatalf("heya byline = %q", got)
	}
	if got := cardSource(sampleCard()); got != "小助手" {
		t.Fatalf("card source = %q", got)
	}
	// Kept in the local preference file for the next start.
	data, err := os.ReadFile(h.a.assistantNameFile)
	if err != nil || strings.TrimSpace(string(data)) != "小助手" {
		t.Fatalf("not kept on disk: %q, %v", data, err)
	}
	// The app's name and connection are untouched.
	if h.a.state.Snapshot().Connection != appstate.Connected {
		t.Fatal("connection changed by a name save")
	}
	if !tt.HasText(locales.SettingsWindowTitle()) {
		t.Fatal("settings window title changed")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		assistantName = "Heya"
		h.a.assistantNameDraft = "Heya"
		h.a.assistantNameError, h.a.assistantNameSaved = "", ""
		tt.Frame()
		saveShot(t, tt, dir+"/settings-assistant-name-default.png")
		h.a.assistantNameDraft = "小助手"
		h.a.saveAssistantName()
		tt.Frame()
		saveShot(t, tt, dir+"/settings-assistant-name-custom.png")
	}
}

// TestAssistantNameBlankResets: saving an empty name goes back to "Heya" and
// removes the file.
func TestAssistantNameBlankResets(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.assistantNameDraft = "小助手"
	if err := h.a.setAssistantName("小助手"); err != nil {
		t.Fatal(err)
	}
	if assistantNameText() != "小助手" {
		t.Fatal("setup did not apply the name")
	}
	h.a.assistantNameDraft = "   "
	h.a.saveAssistantName()
	if assistantNameText() != "Heya" {
		t.Fatalf("blank did not reset: %q", assistantNameText())
	}
	if h.a.assistantNameError != "" {
		t.Fatalf("blank reset reported an error: %q", h.a.assistantNameError)
	}
	if _, err := os.Stat(h.a.assistantNameFile); !os.IsNotExist(err) {
		t.Fatal("blank reset left a file")
	}
}

// TestAssistantNameSaveFailureShowsError: when the file cannot be written, the
// save reports the failure and never claims success, and the name shown now is
// unchanged.
func TestAssistantNameSaveFailureShowsError(t *testing.T) {
	dir := t.TempDir()
	// A regular file where the name's directory should be makes MkdirAll fail.
	blocker := filepath.Join(dir, "blocker")
	if err := os.WriteFile(blocker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	a := &App{assistantNameFile: filepath.Join(blocker, "assistant-name")}
	assistantName = "Heya"
	a.assistantNameDraft = "X"
	a.saveAssistantName()
	if a.assistantNameError != locales.AssistantNameErrorWrite() {
		t.Fatalf("error not shown: %q", a.assistantNameError)
	}
	if a.assistantNameSaved != "" {
		t.Fatalf("falsely marked saved: %q", a.assistantNameSaved)
	}
	if assistantNameText() != "Heya" {
		t.Fatalf("name changed despite the failed save: %q", assistantNameText())
	}
}

// TestAssistantNameReconstructPreserves: a name saved in one App shows in a
// freshly built App that reads the same file.
func TestAssistantNameReconstructPreserves(t *testing.T) {
	file := t.TempDir() + "/assistant-name"

	assistantName = "Heya"
	first := &App{assistantNameFile: file}
	if err := first.setAssistantName("Mochi"); err != nil {
		t.Fatal(err)
	}

	// Simulate a fresh start: the global is back to the default until read.
	assistantName = "Heya"
	second := &App{assistantNameFile: file}
	second.loadAssistantName()

	if assistantNameText() != "Mochi" {
		t.Fatalf("reconstructed name = %q", assistantNameText())
	}
	if second.assistantNameDraft != "Mochi" {
		t.Fatalf("input did not start at the saved name: %q", second.assistantNameDraft)
	}
}

// sampleCard returns a card with no target, the common Heya-authored case.
func sampleCard() appstate.Card {
	return appstate.Card{}
}

func TestAssistantNameLocalRefreshAndFailedReset(t *testing.T) {
	t.Cleanup(func() { assistantName = "Heya" })
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	before := h.a.localSettingsStamp()
	if err := os.WriteFile(h.a.assistantNameFile, []byte("小禾\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if before == h.a.localSettingsStamp() {
		t.Fatal("name file not watched")
	}
	h.a.reloadLocalSettings()
	if assistantNameText() != "小禾" {
		t.Fatal("external name not refreshed")
	}
	if err := os.Remove(h.a.assistantNameFile); err != nil {
		t.Fatal(err)
	}
	h.a.reloadLocalSettings()
	if assistantNameText() != "Heya" {
		t.Fatal("external reset not refreshed")
	}
	if err := os.Mkdir(h.a.assistantNameFile, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.a.assistantNameFile, "block"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	assistantName = "小禾"
	h.a.assistantNameDraft = ""
	h.a.saveAssistantName()
	if assistantNameText() != "小禾" || h.a.assistantNameError == "" || h.a.assistantNameSaved != "" {
		t.Fatal("failed reset claimed success")
	}
}

func TestAssistantNameRefreshKeepsDraft(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.assistantNameDraft = "还没保存"
	h.a.reloadLocalSettings()
	if h.a.assistantNameDraft != "还没保存" {
		t.Fatal("unrelated preference refresh discarded draft")
	}
}

func TestAssistantNameMountedMessagesRefresh(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "名字验收", Status: "idle", CreatedAt: at(-3)}}, history: heyaapi.HistoryPage{Oldest: 1, Watermark: 1, Events: []heyaapi.Event{{ID: 1, Kind: "out", Outlet: "app", Type: "reply", Text: "完整记录原话", CreatedAt: at(-1)}}}}
	api.task = heyaapi.TaskDetail{Task: api.tasks[0], Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "任务原话"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	task := h.main(t)
	mustClick(t, task, "名字验收")
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return s.Task != nil })
	task.Frame()
	mustLabel(t, task, "Heya")
	if err := h.a.setAssistantName("小禾"); err != nil {
		t.Fatal(err)
	}
	task.Frame()
	mustLabel(t, task, "小禾")
	mustLabel(t, task, "任务原话")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, task, dir+"/task-assistant-name-custom.png")
	}
	chat := h.chat(t)
	mustLabel(t, chat, "小禾")
	if err := h.a.setAssistantName("小满"); err != nil {
		t.Fatal(err)
	}
	chat.Frame()
	mustLabel(t, chat, "小满")
	mustLabel(t, chat, "完整记录原话")
}
