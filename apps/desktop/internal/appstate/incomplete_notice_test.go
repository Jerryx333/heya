package appstate

import (
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: an idle task with an unfinished plan reports as waiting; its new
// report still makes a notification, as a done task's does.
func TestIncompleteTaskReportStillNotifies(t *testing.T) {
	task := heyaapi.Task{ID: 1, Status: "idle", DisplayState: "waiting", Incomplete: true, Unseen: true, LatestReport: "task:1:3"}
	if got := taskNoticeKey(task); got != "report:task:1:3" {
		t.Fatalf("计划未完的任务有新回报却不通知：%q", got)
	}
	task.Incomplete = false
	if got := taskNoticeKey(task); got != "" {
		t.Fatalf("真正等老板的任务不该按回报通知：%q", got)
	}
}

// heya's groups: news is coming into 等你, or a report done and unread;
// a report while it is still under way or waiting on something else is none.
func TestColumnNoticeKey(t *testing.T) {
	for _, c := range []struct {
		task heyaapi.Task
		want string
	}{
		{heyaapi.Task{Column: "you", ColumnReason: "decide", LatestReport: "r1", Unseen: true}, "you:decide:r1"},
		{heyaapi.Task{Column: "you", ColumnReason: "decide", LatestReport: "r1"}, "you:decide:r1"},
		{heyaapi.Task{Column: "running", ColumnReason: "background", DisplayState: "done", LatestReport: "r2", Unseen: true}, ""},
		{heyaapi.Task{Column: "waiting", DisplayState: "done", LatestReport: "r3", Unseen: true}, ""},
		{heyaapi.Task{Column: "done", DisplayState: "done", LatestReport: "r4", Unseen: true}, "report:r4"},
		{heyaapi.Task{Column: "done", DisplayState: "done", LatestReport: "r4"}, ""},
	} {
		if got := taskNoticeKey(c.task); got != c.want {
			t.Errorf("%+v: %q, want %q", c.task, got, c.want)
		}
	}
}
