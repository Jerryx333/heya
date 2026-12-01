package main

import (
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: locked to Qwen, which only the other computer has, Auto says the lock is why; turning the lock
// off then takes the old error away instead of leaving it as if the unlocked task could not start either.
func TestFormErrorFollowsTheChoices(t *testing.T) {
	qwen, home := "qwen", "example-userdeMacBook-Pro"
	o := heyaapi.TaskOptions{
		Models:    []heyaapi.TaskOptionModel{{Choice: "local/q", Selection: heyaapi.ModelRef{NS: "local", ID: "q"}, Label: "Qwen3.6 Heretic", Maker: &qwen, Efforts: []*string{nil}, Local: &home}},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "ExampleMacBook-Pro", Self: true}, {ID: "d_1", Name: home}},
		Cells: []heyaapi.TaskCell{
			{Choice: "local/q", Computer: "local", State: "blocked", Why: "model-missing"},
			{Choice: "local/q", Computer: "d_1", State: "blocked", Why: "computer-lock"}},
	}
	if why := o.Cell("local/q", "", "").Why; why != "computer-lock" {
		t.Fatalf("Auto says %q, want computer-lock", why)
	}
	if why := o.Cell("local/q", "", "local").Why; why != "model-missing" {
		t.Fatalf("this computer says %q", why)
	}
	h := newTestApp(t, &testAPI{computers: sampleComputers()}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	h.a.lock.on = true
	h.a.newModel = taskModelPick{"local/q", "q", ""}
	tt := h.main(t)
	h.a.setTaskFormErr(taskCellNote(o.Cell("local/q", "", "")))
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "锁定任务只能在这台运行")
	h.a.lock.on = false
	tt.Frame()
	tt.Frame()
	if hasLabel(tt, "锁定任务只能在这台运行") || h.a.taskFormErr != "" {
		t.Fatal("the lock's error stayed after the lock was turned off")
	}
}
