package main

import (
	"context"
	"reflect"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// keyboardTaskAPI is a running task  that waits on an approval.
func keyboardTaskAPI() *testAPI {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report"}
	item := approvalItem()
	id := int64(7)
	item.Approval.Task = &id
	return &testAPI{
		tasks:   []heyaapi.Task{task},
		task:    heyaapi.TaskDetail{Task: task},
		pending: []heyaapi.PendingItem{item},
	}
}

// focusBox clicks into the task's box, just over the bar under it.
func focusBox(t *testing.T, tt *ui.Tester) {
	t.Helper()
	bar, ok := tt.Find("默认")
	if !ok {
		t.Fatalf("看不到任务的输入框：%q", tt.Texts())
	}
	tt.ClickAt(bar.X+bar.W/2, bar.Y-30)
	if !typing(tt) {
		t.Fatal("点了输入框还是不能打字")
	}
}

func typing(tt *ui.Tester) bool {
	active, _ := tt.TextInputActive()
	return active
}

// TestKeyboardReachesAnApprovalAndBack is the issue's first check: from a new
// task, without the pointer, to the task waiting on an approval, approve it;
// Esc then keeps the task.
func TestKeyboardReachesAnApprovalAndBack(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	if !typing(tt) {
		t.Fatal("新任务的框一打开就该能打字")
	}
	tt.Key(0, ui.KeyEscape)
	if typing(tt) || h.a.sel != selNew {
		t.Fatalf("空框里按 Esc 应该离开输入框、留在新任务：在打字 %v，选中 %q", typing(tt), h.a.sel)
	}
	tt.Key(0, ui.KeyDown) // 要事 (今天 is its part now, #1154 第 1 批)
	if h.a.sel != selHighlights {
		t.Fatalf("第一行应到要事：%q", h.a.sel)
	}
	tt.Key(0, ui.KeyDown) // 等批准
	if h.a.sel != taskSel(7) || h.a.selCard == "" {
		t.Fatalf("↓↓↓ 没走到等批准的那一行：选中 %q / %q", h.a.sel, h.a.selCard)
	}
	tt.Key(0, ui.KeyEnter)
	if !tt.Focused("拒绝") {
		t.Fatal("在 Needs you 那行按回车，焦点没到卡片的第一个按钮")
	}
	// The arrows are the card's now: they leave the left column alone.
	tt.Key(0, ui.KeyDown)
	if h.a.sel != taskSel(7) || !tt.Focused("拒绝") {
		t.Fatalf("焦点在按钮上时 ↓ 还是切了左栏：%q", h.a.sel)
	}
	tt.Key(0, ui.KeyTab)
	if !tt.Focused("批准") {
		t.Fatal("Tab 没从 Reject 走到 Approve")
	}
	tt.Key(0, ui.KeyEnter)
	h.api.mu.Lock()
	approved := append([]string(nil), h.api.approveIDs...)
	h.api.mu.Unlock()
	if !reflect.DeepEqual(approved, []string{"approval-1"}) {
		t.Fatalf("回车没批准：%q", approved)
	}
	tt.Frame()
	// The card answered, its task's own row is the one chosen again.
	h.waitUntil(t, "卡片答完离开", func(s appstate.Snapshot) bool { return len(openCards(s)) == 0 })
	if got := h.a.navCurrent(); got != taskSel(7) {
		t.Fatalf("卡片答完后左栏没有选中行：%q", got)
	}
	tt.Key(0, ui.KeyEscape)
	if h.a.sel != taskSel(7) {
		t.Fatalf("批准后按 Esc 把任务退掉了：%q", h.a.sel)
	}
}

// TestEscapeKeepsAHalfWrittenMessage is the issue's second check: Escape in a
// box with words leaves the box, the words and the page staying; the next
// Escape keeps the page too.
func TestEscapeKeepsAHalfWrittenMessage(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	focusBox(t, tt)
	tt.Type("先数完第五")
	tt.Key(0, ui.KeyEscape)
	if typing(tt) {
		t.Error("有字的框里按 Esc 没离开输入框")
	}
	if h.a.sel != taskSel(7) || *h.a.taskDrafts[7] != "先数完第五" {
		t.Fatalf("按 Esc 跳走了或字没了：%q / %q", h.a.sel, *h.a.taskDrafts[7])
	}
	// Out of the box, the arrows walk the column again.
	tt.Key(0, ui.KeyUp)
	if h.a.sel == taskSel(7) {
		t.Error("离开输入框以后 ↑ 没切左栏")
	}
	h.a.selectTask(7)
	tt.Frame()
	tt.Key(0, ui.KeyEscape)
	if h.a.sel != taskSel(7) || *h.a.taskDrafts[7] != "先数完第五" {
		t.Fatalf("第二次 Esc 把任务退掉了，或任务的草稿丢了：%q / %q", h.a.sel, *h.a.taskDrafts[7])
	}
	h.a.selectNew()

	// The new task's box keeps its words the same way.
	tt.Frame()
	tt.Type("写一半")
	tt.Key(0, ui.KeyEscape)
	if typing(tt) || h.a.sel != selNew || h.a.newDraft != "写一半" {
		t.Fatalf("新任务框里按 Esc：在打字 %v，选中 %q，草稿 %q", typing(tt), h.a.sel, h.a.newDraft)
	}
}

// TestArrowsStayInTheBox keeps Up and Down the field's own while it has the
// focus, and ⌘N a new task from inside it.
func TestArrowsStayInTheBox(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	focusBox(t, tt)
	tt.Type("第一行")
	tt.Key(0, ui.KeyUp)
	tt.Key(0, ui.KeyDown)
	if h.a.sel != taskSel(7) || !typing(tt) {
		t.Fatalf("在输入框里按 ↑↓ 切走了：%q", h.a.sel)
	}
	tt.Key(ui.Cmd, ui.KeyN)
	if h.a.sel != selNew || *h.a.taskDrafts[7] != "第一行" {
		t.Fatalf("输入框里按 ⌘N 没开新任务，或草稿丢了：%q / %q", h.a.sel, *h.a.taskDrafts[7])
	}
}

// TestCmdNPutsTheCaretInTheBox: ⌘N leaves the caret in the new task's box,
// from a task and from the new task form whose box had let the focus go.
func TestCmdNPutsTheCaretInTheBox(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Type("写一半")
	tt.Key(0, ui.KeyEscape)
	if typing(tt) {
		t.Fatal("Esc 没离开新任务的输入框")
	}
	tt.Key(ui.Cmd, ui.KeyN)
	tt.Frame()
	if !typing(tt) || h.a.newDraft != "写一半" {
		t.Fatalf("新任务页按 ⌘N：在打字 %v，草稿 %q", typing(tt), h.a.newDraft)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Key(0, ui.KeyTab)
	tt.Key(ui.Cmd, ui.KeyN)
	tt.Frame()
	if !typing(tt) {
		t.Fatal("焦点在左栏时按 ⌘N，光标没回到输入框")
	}
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	tt.Key(0, ui.KeyTab)
	tt.Key(ui.Cmd, ui.KeyN)
	tt.Frame()
	if h.a.sel != selNew || !typing(tt) {
		t.Fatalf("任务页按 ⌘N：选中 %q，在打字 %v", h.a.sel, typing(tt))
	}
	tt.Type("再写")
	if h.a.newDraft != "写一半再写" {
		t.Fatalf("⌘N 后打的字没进新任务框：%q", h.a.newDraft)
	}
}

// TestClickingNewTaskPutsTheCaretInTheBox: a click that falls just short of
// New task does not open the main chat under it, and a click on New task
// leaves the caret in the box, as ⌘N does, also when the box had let go.
func TestClickingNewTaskPutsTheCaretInTheBox(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.chat(t)
	label, ok := tt.Find("新任务")
	if !ok {
		t.Fatalf("侧栏没有 New task：%q", tt.Texts())
	}
	h.a.sel = selHighlights
	tt.Frame()
	tt.ClickAt(label.X, label.Y+label.H+20)
	tt.Frame()
	if h.a.sel == selChat {
		t.Fatal("点在 New task 下沿旁边，开成了 Main chat")
	}
	h.a.sel = selChat
	tt.Frame()
	tt.ClickAt(label.X, label.Y)
	tt.Frame()
	tt.Type("写一半")
	tt.Key(0, ui.KeyEscape)
	if typing(tt) {
		t.Fatal("Esc 没离开新任务的输入框")
	}
	tt.ClickAt(label.X, label.Y)
	tt.Frame()
	if h.a.sel != selNew || !typing(tt) {
		t.Fatalf("新任务页再点 New task：选中 %q，在打字 %v", h.a.sel, typing(tt))
	}
	tt.Type("再写")
	if h.a.newDraft != "写一半再写" {
		t.Fatalf("点 New task 后打的字没进新任务框：%q", h.a.newDraft)
	}
}

// TestEscapeShutsTheMenuFirst: with a menu open, Escape shuts it and nothing
// else, even while the box with words has the focus.
func TestEscapeShutsTheMenuFirst(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Type("写一半")
	h.a.dirMenu = true
	tt.Frame()
	mustLabel(t, tt, "选择目录…")
	tt.Key(0, ui.KeyEscape)
	if h.a.dirMenu || !typing(tt) {
		t.Fatalf("Esc 没先关菜单，或顺带离开了输入框：菜单 %v，在打字 %v", h.a.dirMenu, typing(tt))
	}
	tt.Key(0, ui.KeyEscape)
	if typing(tt) || h.a.newDraft != "写一半" {
		t.Fatalf("第二次 Esc 没离开输入框，或字没了：%q", h.a.newDraft)
	}
}

// TestTabWalksTheRowsAndTheMenu: the left column's rows and a menu's items
// are stops of Tab.
func TestTabWalksTheRowsAndTheMenu(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Key(0, ui.KeyEscape)
	reach := func(label string) {
		t.Helper()
		for range 30 {
			tt.Key(0, ui.KeyTab)
			if tt.Focused(label) {
				return
			}
		}
		t.Fatalf("按 30 次 Tab 也没走到「%s」", label)
	}
	reach("要事")
	reach("执行命令")
	reach("整理本周提交")
	reach("默认")
	tt.Key(0, ui.KeyEnter)
	if !h.a.dirMenu {
		t.Fatal("在目录按钮上按回车没打开菜单")
	}
	reach("选择目录…")
}

// TestReturnSendsShiftReturnBreaks: Return sends what the box holds,
// Shift+Return breaks the line instead.
func TestReturnSendsShiftReturnBreaks(t *testing.T) {
	api := keyboardTaskAPI()
	api.pending = nil
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	tt.Type("第一行")
	tt.Key(ui.Shift, ui.KeyEnter)
	tt.Type("第二行")
	tt.Frame()
	if got := *h.a.taskDrafts[7]; got != "第一行\n第二行" {
		t.Fatalf("Shift+Return did not break the line: %q", got)
	}
	// Return right after typing, before a frame takes the words into the draft.
	tt.Type("！")
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	tt.Frame()
	if got := *h.a.taskDrafts[7]; got != "" {
		t.Fatalf("the box kept what was sent: %q", got)
	}
	tt.Type("下一句")
	tt.Frame()
	if got := *h.a.taskDrafts[7]; got != "下一句" {
		t.Fatalf("the sent words came back into the box: %q", got)
	}
}
