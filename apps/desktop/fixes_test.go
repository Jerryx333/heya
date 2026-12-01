package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskSendOutcomeStaysWithItsTask: a send to task 7 that fails after the
// owner opened task 8 leaves 8's box alone, and 7 keeps the words for Retry.
func TestTaskSendOutcomeStaysWithItsTask(t *testing.T) {
	api := queueTaskAPI()
	api.taskSendBlock, api.taskSendErr = make(chan struct{}), heyaapi.ErrBadRequest
	h, _ := openQueuedTask(t, api, false)
	done := make(chan error, 1)
	go func() {
		id, err := h.a.state.BeginTaskReply(7, "给 7 的话", "", "", "composer")
		if err == nil {
			err = h.a.state.DeliverTaskMessage(context.Background(), id)
		}
		done <- err
	}()
	h.waitUntil(t, "sending", func(appstate.Snapshot) bool { return h.a.state.TaskSending(7) })
	h.a.state.OpenTask(context.Background(), 8)
	close(api.taskSendBlock)
	if err := <-done; err == nil {
		t.Fatal("the send should fail")
	}
	if h.a.state.TaskSending(8) || len(h.a.state.TaskMessages(8)) != 0 {
		t.Fatal("task 8 took 7's outcome")
	}
	messages := h.a.state.TaskMessages(7)
	if len(messages) != 1 || messages[0].Error == "" || messages[0].Text != "给 7 的话" {
		t.Fatalf("task 7 lost its words: %+v", messages)
	}
	api.mu.Lock()
	api.taskSendErr = nil
	api.mu.Unlock()
	_ = h.a.state.RetryTaskMessage(context.Background(), messages[0].ClientID)
	_ = h.a.state.RetryTaskMessage(context.Background(), messages[0].ClientID) // sent: nothing to retry
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.sendCalls) != 2 || api.sendCalls[0].ID != api.sendCalls[1].ID {
		t.Fatalf("Retry did not send once with the same clientId: %+v", api.sendCalls)
	}
}

// TestWordsTypedWhileSendingStay: the box clears what was sent, not what the
// owner typed while it was on its way.
func TestWordsTypedWhileSendingStay(t *testing.T) {
	api := queueTaskAPI()
	api.taskSendBlock = make(chan struct{})
	h, tt := openQueuedTask(t, api, false)
	h.a.dispatch = func(fn func()) { go fn() } // the send really waits
	draft := h.a.taskDrafts[7]
	*draft = "第一句"
	tt.Frame()
	mustClick(t, tt, "排队发送")
	h.waitUntil(t, "sending", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	*draft = "第二句还没发"
	close(api.taskSendBlock)
	h.waitUntil(t, "sent", func(appstate.Snapshot) bool { return !h.a.state.TaskSending(7) })
	time.Sleep(100 * time.Millisecond) // the box is cleared just after
	tt.Frame()
	if *draft != "第二句还没发" {
		t.Fatalf("the new words were cleared: %q", *draft)
	}
}

// TestSentWordsLeaveTheBoxBeforeTheListRefreshes: once heya has the words
// the box is empty, however long the task list takes to come back.
func TestSentWordsLeaveTheBoxBeforeTheListRefreshes(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, false)
	api.mu.Lock()
	api.tasksSlow = 3 * time.Second
	api.mu.Unlock()
	draft := h.a.taskDrafts[7]
	*draft = "全量测试一下"
	tt.Frame()
	start := time.Now()
	mustClick(t, tt, "排队发送") // the send runs inline in tests
	if took := time.Since(start); took > time.Second {
		t.Fatalf("the send waited %v for the list", took)
	}
	tt.Frame()
	if *draft != "" {
		t.Fatalf("the box kept %q while the list was refreshing", *draft)
	}
}

// TestChatTooLongKeepsTheWords: a message the chat cannot send stays in the
// box and says why.
func TestChatTooLongKeepsTheWords(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	openFullRecord(t, h, tt)
	long := strings.Repeat("字", 10001)
	h.a.chatDraft = long
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	if h.a.chatDraft != long {
		t.Fatal("the words were dropped")
	}
	mustLabel(t, tt, "消息不能为空，也不能超过 10000 字")
}

// TestRemovingAnUploadCancelsIt: × on an attachment still uploading stops
// the upload, so it never takes a place in the quota.
func TestRemovingAnUploadCancelsIt(t *testing.T) {
	api := queueTaskAPI()
	api.uploadBlock = make(chan struct{})
	h, tt := openQueuedTask(t, api, false)
	h.a.dispatch = func(fn func()) { go fn() } // the upload really waits
	dropOnBox(t, tt, tempFiles(t, "big.mov")...)
	tt.Frame()
	removeAttachment(t, tt, "big.mov")
	h.waitUntil(t, "cancelled", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.cancelled == 1
	})
	if len(h.a.attachFor(h.a.taskDrafts[7]).items) != 0 {
		t.Fatal("the attachment is still there")
	}
}

// TestFailedUploadRetries: a failed attachment has Retry, which uploads it
// again in place.
func TestFailedUploadRetries(t *testing.T) {
	api := queueTaskAPI()
	api.uploadErr = heyaapi.ErrBadRequest
	h, tt := openQueuedTask(t, api, false)
	dropOnBox(t, tt, tempFiles(t, "notes.txt")...)
	d := h.a.attachFor(h.a.taskDrafts[7])
	h.waitUntil(t, "failed", func(appstate.Snapshot) bool { return len(d.items) == 1 && d.items[0].err != "" })
	api.mu.Lock()
	api.uploadErr = nil
	api.mu.Unlock()
	tt.Frame()
	mustClick(t, tt, "重试 notes.txt")
	h.waitUntil(t, "uploaded", func(appstate.Snapshot) bool { return len(d.items) == 1 && d.items[0].id != "" })
}

// TestUnreachableUploadRetriesByItself: heya restarting drops the upload;
// the strip tries again on its own rather than wait for Retry.
func TestUnreachableUploadRetriesByItself(t *testing.T) {
	waits := uploadWaits
	uploadWaits = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { uploadWaits = waits })
	api := queueTaskAPI()
	api.uploadDrops = 2
	h, tt := openQueuedTask(t, api, false)
	dropOnBox(t, tt, tempFiles(t, "notes.txt")...)
	d := h.a.attachFor(h.a.taskDrafts[7])
	h.waitUntil(t, "uploaded", func(appstate.Snapshot) bool { return len(d.items) == 1 && d.items[0].id != "" })
	if d.items[0].err != "" {
		t.Fatalf("err = %q", d.items[0].err)
	}

	// Still unreachable after the last wait: say so, with Retry.
	api.uploadDrops = len(uploadWaits) + 1
	dropOnBox(t, tt, tempFiles(t, "more.txt")...)
	h.waitUntil(t, "failed", func(appstate.Snapshot) bool { return len(d.items) == 2 && d.items[1].err == "连不上" })
	tt.Frame()
	mustClick(t, tt, "重试 more.txt")
	h.waitUntil(t, "retried", func(appstate.Snapshot) bool { return d.items[1].id != "" })
}

// TestOverfullBoxWaits: more than maxAttachments, as a taken-back message
// can bring, keep Send off and say how many to remove.
func TestOverfullBoxWaits(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, false)
	d := h.a.attachFor(h.a.taskDrafts[7])
	for i := range maxAttachments + 1 {
		d.add(attachItem{name: "f", id: fmt.Sprintf("%032x", i+1)})
	}
	tt.Frame()
	mustLabel(t, tt, fmt.Sprintf("最多 %d 个附件：移除 1 个才能发送", maxAttachments))
	if _, ok := d.ready(); ok {
		t.Fatal("an overfull box is ready to send")
	}
}

// TestSessionsSayWhenTheyFailToLoad: no list yet says Loading…, a failure
// says why with Retry, never a plain "No sessions".
func TestSessionsSayWhenTheyFailToLoad(t *testing.T) {
	api := &testAPI{sessionsErr: &heyaapi.Error{Status: 503, Code: "busy"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.RefreshSessions(context.Background())
	tt.Frame()
	if hasLabel(tt, "没有会话") {
		t.Fatal("a failure looks like an empty list")
	}
	mustLabel(t, tt, "重试读取会话")
	api.mu.Lock()
	api.sessionsErr = nil
	api.mu.Unlock()
	mustClick(t, tt, "重试读取会话")
	h.waitUntil(t, "loaded", func(s appstate.Snapshot) bool { return s.SessionsLoaded && s.SessionsError == "" })
	tt.Frame()
	mustLabel(t, tt, "没有会话")
}

// TestTaskWordsLeaveTheBoxAtOnce: a click empties the box and shows the
// words as Sending… before heya answers; if heya refuses them, Put back returns
// the words and attachments, once the box is empty (「先发送
// 成功，然后 loading」).
func TestTaskWordsLeaveTheBoxAtOnce(t *testing.T) {
	api := queueTaskAPI()
	api.taskSendBlock, api.taskSendErr = make(chan struct{}), heyaapi.ErrBadRequest
	h, tt := openQueuedTask(t, api, false)
	h.a.dispatch = func(fn func()) { go fn() } // the send really waits
	draft := h.a.taskDrafts[7]
	*draft = "慢慢发的话"
	h.a.attachFor(draft).add(attachItem{id: "att-1", name: "a.png"})
	tt.Frame()
	mustClick(t, tt, "排队发送")
	tt.Frame()
	if *draft != "" || len(h.a.attachFor(draft).items) != 0 {
		t.Fatalf("the box kept %q while the words were on their way", *draft)
	}
	// Looks sent at once; Sending… only once it is slow.
	if !hasText(tt, "慢慢发的话") || !hasText(tt, "1 个附件") || hasText(tt, "发送中…") {
		t.Fatalf("the words are not shown quietly on their way: %q", tt.Texts())
	}
	tt.Advance(quietSend)
	tt.Frame()
	if !hasText(tt, "发送中… · 1 个附件") {
		t.Fatalf("a slow send does not say so: %q", tt.Texts())
	}
	close(api.taskSendBlock)
	h.waitUntil(t, "failed", func(appstate.Snapshot) bool {
		messages := h.a.state.TaskMessages(7)
		return len(messages) == 1 && messages[0].Error != ""
	})
	*draft = "新写的"
	tt.Frame()
	if !hasText(tt, "没发出去 · 1 个附件") {
		t.Fatal("the failure is not shown")
	}
	_ = tt.Click("放回输入框") // off while the box has words
	tt.Frame()
	if *draft != "新写的" || len(h.a.state.TaskMessages(7)) != 1 {
		t.Fatalf("Put back over new words: %q", *draft)
	}
	*draft = ""
	tt.Frame()
	mustClick(t, tt, "放回输入框")
	tt.Frame()
	if *draft != "慢慢发的话" || len(h.a.attachFor(draft).items) != 1 {
		t.Fatalf("Put back gave %q and %d attachments", *draft, len(h.a.attachFor(draft).items))
	}
	if len(h.a.state.TaskMessages(7)) != 0 {
		t.Fatal("the failed words are still shown")
	}
}

// TestTaskWordsThatCannotGoStay: words over the limit never leave the box.
func TestTaskWordsThatCannotGoStay(t *testing.T) {
	h, tt := openQueuedTask(t, queueTaskAPI(), false)
	draft := h.a.taskDrafts[7]
	*draft = strings.Repeat("字", 10001)
	tt.Frame()
	mustClick(t, tt, "排队发送")
	tt.Frame()
	if *draft == "" || len(h.a.state.TaskMessages(7)) != 0 {
		t.Fatal("the words left the box")
	}
	mustLabel(t, tt, "消息不能为空，也不能超过 10000 字")
}
