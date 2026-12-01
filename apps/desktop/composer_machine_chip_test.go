package main

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// machineChipApp is a task moved to another Mac, its page open at width.
func machineChipApp(t *testing.T, width int) *ui.Tester {
	t.Helper()
	id := int64(1324)
	machine := "peer:d_oj_unTp3AUNSVQpbjINRxw"
	row := heyaapi.Task{ID: id, Title: "快捷按钮", Status: "idle", Dir: "tasks", Machine: machine, CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done",
		Computer: &heyaapi.TaskComputer{Name: "example-userdeMacBook-Pro"}}
	detail := row
	detail.Computer = nil
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(id)
	h.a.state.OpenTask(context.Background(), id)
	tt := ui.NewTester(h.a.mainView, width, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !tt.HasText("发送") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	for i := 0; i < 5; i++ {
		tt.Frame()
	}
	return tt
}

// TestComposerMachineChipNamesTheMac (「快捷按钮怎么只剩一个了」): the
// box says the other Mac by name, not peer:<id>, and the quick replies keep
// their place on the bar.
func TestComposerMachineChipNamesTheMac(t *testing.T) {
	// 1000: the raw id sent the quick replies away here; the name leaves them room.
	width := 1000
	tt := machineChipApp(t, width)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/machine-chip.png")
	}
	texts := strings.Join(tt.Texts(), "|")
	if strings.Contains(texts, "peer:") {
		t.Errorf("the raw peer id is on screen: %q", texts)
	}
	// The box shows only an icon: the long name stays in the header.
	// Row, header and the icon's label; never written out in the box.
	if strings.Count(texts, "example-userdeMacBook-Pro") > 3 {
		t.Errorf("the name is written in the box too: %q", texts)
	}
	if !tt.HasText("继续") {
		t.Errorf("the quick replies left the bar at %d: %q", width, texts)
	}
}

//: the task's box named the other Mac by its raw peer id, which pushed
// the quick replies off the bar.
func TestMachineNameUsesListedName(t *testing.T) {
	task := heyaapi.Task{ID: 7, Machine: "peer:d_oj_unTp3AUNSVQpbjINRxw"}
	listed := []heyaapi.Task{{ID: 7, Machine: task.Machine, Computer: &heyaapi.TaskComputer{Name: "example-mac-b"}}}
	if got := machineName(listed, task); got != "example-mac-b" {
		t.Fatalf("listed name: got %q", got)
	}
	if got := machineName(nil, task); got != "d_oj_unT…" {
		t.Fatalf("no name yet: got %q", got)
	}
	if got := machineName(nil, heyaapi.Task{Machine: "studio"}); got != "studio" {
		t.Fatalf("plain machine: got %q", got)
	}
}

// Edge cases of machineName: a bare "peer:", a listed row without a name.
func TestMachineNameEdges(t *testing.T) {
	bare := heyaapi.Task{ID: 1, Machine: "peer:"}
	if got := machineName(nil, bare); got != "peer:" {
		t.Errorf("bare peer: got %q", got)
	}
	noName := []heyaapi.Task{{ID: 2, Computer: &heyaapi.TaskComputer{Name: ""}}}
	if got := machineName(noName, heyaapi.Task{ID: 2, Machine: "peer:abc"}); got != "abc" {
		t.Errorf("unnamed row: got %q", got)
	}
}

// TestQuickRepliesWhileWorking: a
// task at work keeps 继续 / 中文回答 / 怎么样了 beside ■ on an empty box.
func TestQuickRepliesWhileWorking(t *testing.T) {
	row := heyaapi.Task{ID: 31, Title: "在干活", Status: "running", Dir: "heya", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: row}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(31)
	h.a.state.OpenTask(context.Background(), 31)
	tt := ui.NewTester(h.a.mainView, 1400, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !tt.HasText("干活中") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/working-asks.png")
	}
	for _, words := range []string{"继续", "中文回答", "怎么样了"} {
		if !tt.HasText(words) {
			t.Errorf("no %s while working: %q", words, tt.Texts())
		}
	}
	if !hasLabel(tt, "打断") {
		t.Errorf("■ left the bar: %q", tt.Texts())
	}
}
