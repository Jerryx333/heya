package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"
	"testing"
)

func (f *testAPI) UndoTask(_ context.Context, _ int64, offer heyaapi.TaskUndo) (heyaapi.Withdrawn, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if offer.Mode == "step" {
		f.task.Timeline = f.task.Timeline[:1]
		f.task.Undo.Step = nil
		return heyaapi.Withdrawn{Text: "earlier owner words"}, nil
	}
	f.task.Timeline = nil
	f.task.Undo = heyaapi.TaskUndo{}
	return heyaapi.Withdrawn{Text: "改完重发的原话", Attachments: []string{"undo-image"}, Files: []heyaapi.FileInfo{{ID: "undo-file", Name: "notes.pdf", Size: 12}}}, nil // l10n:content test draft
}

func TestTaskUndoButtonAndDraft(t *testing.T) {
	task := heyaapi.Task{ID: 1081, Title: "Undo task", Kind: "claude", Status: "idle"}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "owner", Text: "old withdrawn words", At: 1000}}, Undo: heyaapi.TaskUndo{Supported: true, Request: "app:last", Revision: "rev"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(task.ID)
	h.a.state.OpenTask(context.Background(), task.ID)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	tt.Frame()
	mustLabel(t, tt, "撤销")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-undo.png"))
	}
	mustClick(t, tt, "撤销")
	mustLabel(t, tt, "撤销上一步")
	mustClick(t, tt, "撤销上一轮")
	h.waitUntil(t, "undo restores draft", func(_ appstate.Snapshot) bool { return *h.a.taskDrafts[task.ID] == "改完重发的原话" }) // l10n:content test draft
	// The turn's image and file come back to the box with its words, already uploaded.
	items := h.a.attachFor(h.a.taskDrafts[task.ID]).items
	if len(items) != 2 || items[0].id != "undo-image" || !items[0].image || items[1].id != "undo-file" || items[1].name != "notes.pdf" {
		t.Fatalf("undo put back %+v", items)
	}
	tt.Frame()
	if hasText(tt, "old withdrawn words") {
		t.Fatal("withdrawn turn still displayed")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-undo-draft.png"))
	}
}

func TestTaskUndoStepRefillsDraftAndKeepsEarlierWords(t *testing.T) {
	task := heyaapi.Task{ID: 1081, Title: "Undo task", Kind: "claude", Status: "idle"}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "owner", Text: "earlier owner words", At: 1000}, {Kind: "report", Text: "last step words", At: 1100}}, Undo: heyaapi.TaskUndo{Supported: true, Step: &heyaapi.TaskUndo{Supported: true, Request: "app:last", Revision: "step"}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(task.ID)
	h.a.state.OpenTask(context.Background(), task.ID)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	tt.Frame()
	mustClick(t, tt, "撤销")
	mustClick(t, tt, "撤销上一步")
	h.waitUntil(t, "step refresh", func(s appstate.Snapshot) bool {
		return s.Task != nil && len(s.Task.Timeline) == 1 && *h.a.taskDrafts[task.ID] == "earlier owner words"
	})
	tt.Frame()
	if *h.a.taskDrafts[task.ID] != "earlier owner words" {
		t.Fatal("step did not refill owner words")
	}
	mustLabel(t, tt, "earlier owner words")
	if hasText(tt, "last step words") {
		t.Fatal("last step still displayed")
	}
}

func TestTaskUndoReasonsAndWakeupText(t *testing.T) {
	for _, reason := range []string{"running-queued", "no-owner-message", "remote-unreachable", "not-claude", "transcript-missing", "undo-checking", "undo-timeout"} {
		if got := taskUndoReason(reason); got == "" || got == taskUndoReason("") {
			t.Fatalf("missing undo reason %s", reason)
		}
	}
	if got := locales.TasksUndoWakeups(5); !strings.Contains(got, "5") {
		t.Fatal("missing wakeup count")
	}
}
