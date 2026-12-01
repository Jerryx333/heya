package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestTaskUnreadFollowsServerReportsAndSuccessfulReads(t *testing.T) {
	idle := heyaapi.Task{ID: 7, Status: "idle", LatestReport: "first", Unseen: true}
	api := &fakeAPI{tasks: []heyaapi.Task{idle}, task: heyaapi.TaskDetail{Task: idle}}
	s := &State{api: api}
	ctx := context.Background()
	s.setTasks(api.tasks)
	if !s.Snapshot().TaskUnread[7] {
		t.Fatal("server unread lost")
	}
	api.taskErr = errors.New("offline")
	s.OpenTask(ctx, 7)
	if !s.Snapshot().TaskUnread[7] {
		t.Fatal("failed read cleared unread")
	}
	api.taskErr = nil
	api.taskSeenErr = errors.New("offline")
	s.RefreshTask(ctx, 7)
	if !s.Snapshot().TaskUnread[7] || s.Snapshot().TaskError == "" {
		t.Fatal("failed seen acknowledgement cleared unread or hid its error")
	}
	api.taskSeenErr = nil
	s.RefreshTask(ctx, 7)
	if s.Snapshot().TaskUnread[7] {
		t.Fatal("successful read did not persist seen")
	}
	s.CloseTaskView()
	// Fresh state represents reopening the App: server read markers survive.
	reopened := &State{api: api}
	reopened.RefreshTasks(ctx)
	if reopened.Snapshot().TaskUnread[7] {
		t.Fatal("read report became new after restart")
	}
	// Even when running was never observed (disconnected), the report ID changes.
	idle.LatestReport = "second"
	api.tasks = []heyaapi.Task{idle}
	api.task = heyaapi.TaskDetail{Task: idle}
	reopened.RefreshTasks(ctx)
	if !reopened.Snapshot().TaskUnread[7] {
		t.Fatal("new report between idle lists missed")
	}
	snapshot := reopened.Snapshot()
	delete(snapshot.TaskUnread, 7)
	if !reopened.Snapshot().TaskUnread[7] {
		t.Fatal("snapshot aliases state")
	}
	reopened.RefreshTask(ctx, 7)
	if !reopened.Snapshot().TaskUnread[7] {
		t.Fatal("unopened task marked read")
	}
	reopened.OpenTask(ctx, 7)
	if reopened.Snapshot().TaskUnread[7] {
		t.Fatal("new report stayed unread after opening")
	}
	// A first idle without a report is never a new completion.
	reopened.setTasks([]heyaapi.Task{{ID: 8, Status: "idle"}})
	if len(reopened.Snapshot().TaskUnread) != 0 {
		t.Fatal("idle without report marked new")
	}
}
