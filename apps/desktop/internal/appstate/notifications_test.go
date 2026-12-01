package appstate

import (
	"context"
	"encoding/json"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
	"time"
)

func TestChatNotificationsOnlyNewReplies(t *testing.T) {
	var got []int64
	s := New(Deps{NotifyChat: func(e heyaapi.Event) { got = append(got, e.ID) }})
	sendTo := func(id int64, kind, outlet string) {
		s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: id, Kind: "out", Outlet: outlet, Type: kind, Text: "private reply"}})
	}
	send := func(id int64, kind string) { sendTo(id, kind, "app") }
	send(1, "reply") // before hello
	s.HandleFrame(context.Background(), "hello", json.RawMessage(`{"watermark":5}`))
	send(5, "reply")
	send(6, "approval")
	send(7, "reply")
	send(7, "reply")
	sendTo(8, "reply", "discord-dm") // Discord already has it
	sendTo(8, "reply", "discord-home")
	s.HandleFrame(context.Background(), "hello", json.RawMessage(`{"watermark":10}`))
	send(9, "reply") // reconnect backlog
	send(11, "reply")
	if len(got) != 2 || got[0] != 7 || got[1] != 11 {
		t.Fatalf("notifications: %v", got)
	}
}

func TestTaskNotificationsFirstLoadAndTransitions(t *testing.T) {
	var got []heyaapi.Task
	s := New(Deps{NotifyTask: func(task heyaapi.Task) { got = append(got, task) }})
	task := heyaapi.Task{ID: 1, Title: "title", DisplayState: "done", Unseen: true, LatestReport: "first"}
	s.setTasks([]heyaapi.Task{task})
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 0 {
		t.Fatal("initial or duplicate report notified")
	}
	task.LatestReport = "second"
	s.setTasks([]heyaapi.Task{task})
	s.setTasks([]heyaapi.Task{task})
	task.DisplayState = "error"
	s.setTasks([]heyaapi.Task{task})
	s.setTasks([]heyaapi.Task{task})
	task.DisplayState = "done"
	task.LatestReport = "seen"
	task.Unseen = false
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 2 || got[0].LatestReport != "second" || got[1].DisplayState != "error" {
		t.Fatalf("notifications: %+v", got)
	}
}

func TestTaskNotificationsSurviveAMissingList(t *testing.T) {
	var got []heyaapi.Task
	s := New(Deps{NotifyTask: func(task heyaapi.Task) { got = append(got, task) }})
	report := heyaapi.Task{ID: 1, DisplayState: "done", Unseen: true, LatestReport: "r1"}
	failed := heyaapi.Task{ID: 2, DisplayState: "error", LatestReport: "r0"}
	s.setTasks(nil)
	s.setTasks([]heyaapi.Task{report, failed})
	s.setTasks(nil)
	failed.Unseen = false
	s.setTasks([]heyaapi.Task{report, failed})
	if len(got) != 2 {
		t.Fatalf("first sighting: %+v", got)
	}
	got = nil
	s.setTasks([]heyaapi.Task{})
	s.setTasks([]heyaapi.Task{report, failed})
	if len(got) != 0 {
		t.Fatalf("a task back in the list notified again: %+v", got)
	}
	failed.DisplayState = "working"
	s.setTasks([]heyaapi.Task{report, failed})
	failed.DisplayState = "error"
	s.setTasks([]heyaapi.Task{report, failed})
	if len(got) != 1 || got[0].ID != 2 {
		t.Fatalf("an error after working again: %+v", got)
	}
}

// heya's reply to task reports is read in the task: no chat notification.
func TestChatNotificationsSkipTaskReplies(t *testing.T) {
	var got []int64
	s := New(Deps{NotifyChat: func(e heyaapi.Event) { got = append(got, e.ID) }})
	s.HandleFrame(context.Background(), "hello", json.RawMessage(`{"watermark":1}`))
	s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 2, Kind: "out", Outlet: "app", Type: "reply", Text: "about #70", Tasks: []int64{70}}})
	s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 3, Kind: "out", Outlet: "app", Type: "reply", Text: "chat"}})
	if len(got) != 1 || got[0] != 3 {
		t.Fatalf("notifications: %v", got)
	}
}

// An interim report, said while what the turn started still runs, is neither
// noticed nor unread until that work ends or a report asks (// 「任务跳上来又自己跳下去，然后还有提示音」).
func TestInterimReportWaitsForItsWorkToEnd(t *testing.T) {
	var got []heyaapi.Task
	now := time.Unix(1000, 0)
	s := New(Deps{NotifyTask: func(task heyaapi.Task) { got = append(got, task) }, Now: func() time.Time { return now }})
	agent := []heyaapi.TaskBackground{{Kind: "agent", Label: "查代码"}}
	task := heyaapi.Task{ID: 1, Status: "running", DisplayState: "working"}
	s.setTasks([]heyaapi.Task{task})
	task.Status, task.DisplayState, task.Unseen, task.LatestReport, task.Background = "idle", "done", true, "r1", agent
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 0 || s.Snapshot().TaskUnread[1] {
		t.Fatalf("an interim report was news: %+v, unread %v", got, s.Snapshot().TaskUnread[1])
	}
	// The work ended: the session's next turn starts a moment later, so the row does not hop meanwhile.
	task.Background = nil
	s.setTasks([]heyaapi.Task{task})
	now = now.Add(interimGrace / 2)
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 0 || s.Snapshot().TaskUnread[1] {
		t.Fatalf("the report was news before its session could wake: %+v", got)
	}
	woke := task
	woke.Status, woke.DisplayState, woke.Unseen = "running", "working", false
	s.setTasks([]heyaapi.Task{woke})
	now = now.Add(2 * interimGrace)
	s.setTasks([]heyaapi.Task{woke})
	if len(got) != 0 || s.Snapshot().TaskUnread[1] {
		t.Fatalf("a task that woke was news: %+v", got)
	}
	// Interim again, its work ends and no turn follows: past the grace the same report is one to read.
	task.Background = agent
	s.setTasks([]heyaapi.Task{task})
	task.Background = nil
	s.setTasks([]heyaapi.Task{task})
	now = now.Add(interimGrace)
	s.recheckTasks()
	if len(got) != 1 || !s.Snapshot().TaskUnread[1] {
		t.Fatalf("the report was not news once its work ended: %+v", got)
	}
	// A report that asks is news at once, whatever still runs.
	task.LatestReport, task.Decide, task.Background = "r2", true, agent
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 2 || !got[1].Decide || !s.Snapshot().TaskUnread[1] {
		t.Fatalf("a report that asks waited: %+v", got)
	}
	// A server left up on purpose is no work under way.
	task.LatestReport, task.Decide, task.Background = "r3", false, []heyaapi.TaskBackground{{Label: "dev server", Service: true}}
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 3 {
		t.Fatalf("a report beside a service waited: %+v", got)
	}
}

func TestAttentionBaselinesAndDeduplicatesReasons(t *testing.T) {
	var got []heyaapi.Task
	deps := Deps{NotifyTask: func(task heyaapi.Task) { got = append(got, task) }}
	task := heyaapi.Task{ID: 1, Column: "you", ColumnReason: "error", LatestReport: "old",
		Activity: &heyaapi.TaskActivity{Why: "出错了"}}
	s := New(deps)
	s.setTasks([]heyaapi.Task{task})
	task.LatestReport = "new"
	task.Activity = &heyaapi.TaskActivity{Why: "出错了 · 状态可能过时"}
	s.setTasks([]heyaapi.Task{task})
	s.setTasks(nil)
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 0 {
		t.Fatalf("首启、过时后缀、重新出现不应补发：%v", got)
	}
	task.ColumnReason = "decide"
	s.setTasks([]heyaapi.Task{task})
	if len(got) != 1 {
		t.Fatalf("新原因应通知一次：%v", got)
	}
	New(deps).setTasks([]heyaapi.Task{task})
	if len(got) != 1 {
		t.Fatalf("重启不应补发：%v", got)
	}
}

func TestClaudeOutageMergesTaskAndAlertNotifications(t *testing.T) {
	var tasks, alerts, events, cards int
	deps := Deps{NotifyTask: func(heyaapi.Task) { tasks++ }, NotifyClaude: func(heyaapi.Alert) { alerts++ },
		NotifyAlert: func(heyaapi.Event) { events++ }, Notify: func(Notice) { cards++ }}
	s := New(deps)
	s.setTasks(nil)
	s.setAlerts(nil)
	s.applyPending(nil)
	s.applyPending([]heyaapi.PendingItem{{ID: "claude-question", Target: "question", ClaudeAlert: true}})
	s.chatReady = true
	auth := &heyaapi.WaitReason{Kind: "auth", MachineName: "本机"}
	list := []heyaapi.Task{
		{ID: 1, Kind: "claude", Column: "you", ColumnReason: "error", WaitReason: auth, Activity: &heyaapi.TaskActivity{ClaudeAlert: true}},
		{ID: 2, Kind: "claude", Column: "you", ColumnReason: "error", WaitReason: auth, Activity: &heyaapi.TaskActivity{ClaudeAlert: true}},
	}
	s.setTasks(list)
	s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 1, Kind: "out", Outlet: "app", Type: "notice", Category: "alert", AlertKind: "claude", Text: "Claude 登录失效"}})
	live := []heyaapi.Alert{{Key: "claude-auth", Since: 1}}
	s.setAlerts(live)
	s.setAlerts(nil)
	s.setAlerts(live)
	restarted := New(deps)
	restarted.setAlerts(live)
	restarted.setTasks(list)
	if alerts != 1 || tasks != 0 || events != 0 || cards != 0 {
		t.Fatalf("一次掉线只发一条，实际实时告警 %d、任务 %d、事件 %d、卡片 %d", alerts, tasks, events, cards)
	}
}

func TestAttentionNotifiesForNewDecisionsAndAfterRetry(t *testing.T) {
	var got []heyaapi.Task
	s := New(Deps{NotifyTask: func(task heyaapi.Task) { got = append(got, task) }})
	task := heyaapi.Task{ID: 1, Column: "running"}
	s.setTasks([]heyaapi.Task{task})
	check := func(want int) {
		t.Helper()
		s.setTasks([]heyaapi.Task{task})
		s.setTasks([]heyaapi.Task{task})
		if len(got) != want {
			t.Fatalf("column %q, reason %q, report %q: got %d notifications, want %d", task.Column, task.ColumnReason, task.LatestReport, len(got), want)
		}
	}
	task.Column, task.ColumnReason, task.LatestReport = "you", "decide", "r1"
	check(1)
	task.LatestReport = "r2"
	check(2)
	task.ColumnReason = "error"
	check(3)
	s.setTasks(nil)
	check(3)
	task.Column, task.ColumnReason = "running", ""
	check(3)
	task.Column, task.ColumnReason = "you", "error"
	check(4)
}

func TestChildDecisionNotifiesFromSourceReport(t *testing.T) {
	var notices int
	s := New(Deps{NotifyTask: func(heyaapi.Task) { notices++ }})
	s.setTasks(nil)
	task := heyaapi.Task{ID: 1, Column: "you", ColumnReason: "decide", Activity: &heyaapi.TaskActivity{
		Who: &heyaapi.TaskActivityWho{ID: 2}, ReportRef: "report:r1",
	}}
	s.setTasks([]heyaapi.Task{task})
	task.LatestReport = "parent-report"
	s.setTasks([]heyaapi.Task{task})
	task.Activity.ReportRef = "report:r2"
	s.setTasks([]heyaapi.Task{task})
	if notices != 2 {
		t.Fatalf("two child reports should notify once each, got %d", notices)
	}
	task.Column = "running"
	s.setTasks([]heyaapi.Task{task})
	task.Column = "you"
	s.setTasks([]heyaapi.Task{task})
	if notices != 3 {
		t.Fatalf("child should notify again after the row leaves Needs you, got %d", notices)
	}
}

func TestOnlyExplicitLocalAlertsNotify(t *testing.T) {
	var got []int64
	s := New(Deps{NotifyAlert: func(event heyaapi.Event) { got = append(got, event.ID) }})
	s.chatReady = true
	for i, kind := range []string{"", "claude", "task-safeguard", "local"} {
		s.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{
			ID: int64(i + 1), Kind: "out", Outlet: "app", Type: "notice", Category: "alert", AlertKind: kind, Text: "alert",
		}})
	}
	if len(got) != 1 || got[0] != 4 {
		t.Fatalf("notifications: %v", got)
	}
}
