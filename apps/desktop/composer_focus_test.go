package main

import (
	"context"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func TestClickConversationFocusesComposer(t *testing.T) {
	api := keyboardTaskAPI()
	api.pending = nil
	api.sessions = heyaapi.SessionsResponse{Sessions: ownerSessions()[2:]}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	for _, label := range []string{"整理本周提交", "整理本周提交"} {
		mustClick(t, tt, label)
		if h.a.selectedTask() != 0 {
			h.waitUntil(t, "任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
		}
		tt.Frame()
		if !typing(tt) {
			t.Fatalf("点击 %s 后不能直接打字", label)
		}
		tt.Type("草稿")
		h.a.state.RefreshSessions(context.Background())
		tt.Frame()
		if !typing(tt) {
			t.Fatal("刷新打断了正在输入的会话")
		}
		tt.Key(0, ui.KeyEscape)
		h.a.state.RefreshSessions(context.Background())
		tt.Frame()
		if typing(tt) {
			t.Fatal("刷新抢回了已离开的输入框焦点")
		}
		mustClick(t, tt, label)
		tt.Frame()
		if !typing(tt) {
			t.Fatalf("再点当前会话 %s 后不能打字", label)
		}
	}
	if got := *h.a.taskDrafts[7]; got != "草稿草稿" {
		t.Fatalf("任务草稿未保留：%q", got)
	}
	// Arrow navigation must keep focus on the row, including delayed details.
	tt.Key(0, ui.KeyEscape)
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	if typing(tt) {
		t.Fatal("方向键浏览列表被输入框抢了焦点")
	}
}

// Sending leaves the caret ready for the next sentence, even when the
// pointer moved focus to Send and the task starts working after Return.
func TestSendingKeepsComposerFocus(t *testing.T) {
	for _, kind := range []string{"task"} {
		for _, method := range []string{"click", "return", "command-return"} {
			t.Run(kind+"/"+method, func(t *testing.T) {
				api := keyboardTaskAPI()
				api.pending = nil
				api.task.Task.Status, api.tasks[0].Status = "idle", "idle"
				api.sessions = heyaapi.SessionsResponse{Sessions: ownerSessions()[2:]}
				h := newTestApp(t, api, true)
				h.waitReady(t)
				h.a.state.RefreshSessions(context.Background())
				tt := h.main(t)
				var draft *string
				if kind == "task" {
					mustClick(t, tt, "整理本周提交")
					h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
					tt.Frame()
					draft = h.a.taskDrafts[7]
				} else {
					mustClick(t, tt, "热更新方案")
					tt.Frame()
					draft = h.a.sessionDrafts["2222222222222222"]
				}
				tt.Type("第一句")
				if method == "click" {
					mustClick(t, tt, "发送")
				} else {
					mods := ui.Modifiers(0)
					if method == "command-return" {
						mods = ui.Cmd
					}
					tt.Key(mods, ui.KeyEnter)
				}
				tt.Frame()
				if *draft != "" || !typing(tt) {
					t.Fatalf("发送后不能接着输入：草稿 %q，焦点 %v", *draft, typing(tt))
				}
				if kind == "task" {
					api.mu.Lock()
					api.task.Task.Status, api.tasks[0].Status = "running", "running"
					api.mu.Unlock()
					h.a.state.RefreshTask(context.Background(), 7)
					tt.Frame()
					if !typing(tt) {
						t.Fatal("任务开始运行后输入框失焦")
					}
				}
				tt.Type("第二句")
				tt.Frame()
				if *draft != "第二句" {
					t.Fatalf("发送后第二句没进输入框：%q", *draft)
				}
			})
		}
	}
}

// Keep a request pending without sleeping or running UI callbacks on a
// second goroutine. Its completion must respect where the owner moved next.

func TestTaskStatusChangesPreserveCaret(t *testing.T) {
	api := keyboardTaskAPI()
	api.pending = nil
	api.task.Task.Status, api.tasks[0].Status = "idle", "idle"
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	tt.Type("甲乙")
	tt.Key(0, ui.KeyLeft)
	for _, status := range []string{"running", "idle", "running", "idle"} {
		api.mu.Lock()
		api.task.Task.Status, api.tasks[0].Status = status, status
		api.mu.Unlock()
		h.a.state.RefreshTask(context.Background(), 7)
		tt.Frame()
		if !typing(tt) {
			t.Fatalf("状态变成 %s 后失焦", status)
		}
		tt.Type("中")
	}
	if got := *h.a.taskDrafts[7]; got != "甲中中中中乙" {
		t.Fatalf("状态变化移动了光标：%q", got)
	}
	tt.Key(0, ui.KeyEscape)
	api.mu.Lock()
	api.task.Task.Status = "running"
	api.mu.Unlock()
	h.a.state.RefreshTask(context.Background(), 7)
	tt.Frame()
	if typing(tt) {
		t.Fatal("状态变化抢回了主动离开的焦点")
	}
}

func TestQuickReplyReturnsComposerFocus(t *testing.T) {
	for _, label := range []string{"继续", "中文回答", "怎么样了"} {
		t.Run(label, func(t *testing.T) {
			api := keyboardTaskAPI()
			api.pending = nil
			api.task.Task.Status, api.tasks[0].Status = "idle", "idle"
			h := newTestApp(t, api, true)
			h.waitReady(t)
			tt := h.main(t)
			mustClick(t, tt, "整理本周提交")
			h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
			tt.Frame()
			mustClick(t, tt, label)
			tt.Type("补充一句")
			if got := *h.a.taskDrafts[7]; got != "补充一句" {
				t.Fatalf("快捷回复后不能续写：%q", got)
			}
		})
	}
}
