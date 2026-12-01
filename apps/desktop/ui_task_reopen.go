package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The buttons at the top of a task's page. An open task can be attached to
// in Terminal and closed; a closed or stopped one can be opened again (// 老板): on its old conversation when heya can go on with it, else
// on a new one told what the task did, which the note under the title says.
func (a *App) taskHeaderButtons(c *ui.Context, id int64, task heyaapi.Task, listed bool, queued int, board bool) {
	if listed && (task.Status == "closed" || task.Status == "stopped") {
		if kit.OutlineButton(c, locales.TaskHeaderReopen()).Disabled(a.taskReopening == id).
			Tooltip(locales.TaskHeaderReopenHint()).Clicked() {
			a.reopenTask(id)
		}
		a.taskMenuButton(c, task, queued)
		return
	}
	a.boardHeaderButton(c, id, task, board)
	canClose := listed && taskActive(task.Status)
	// Pin, later, copy the number, Finder, Terminal and close are in its ⋯ ( 第 2 批).
	if listed {
		a.taskMenuButton(c, task, queued)
	}
	// ⌘⇧W is 关闭任务 in the ⋯, still asking first;
	// ⌘W stays the menu's Close Window.
	if canClose {
		c.OnWindowShortcut(ui.Cmd|ui.Shift, ui.KeyW, func() { a.confirmClose(id, queued) })
	}
}

// closeTaskKey is printed after the Close button's hint.
var closeTaskKey = shortcutSymbols("CmdOrCtrl+Shift+W")

// taskHeaderNotes is the line under the state line and plan: why Terminal did not open,
// or that reopening started a new conversation.
func (a *App) taskHeaderNotes(c *ui.Context, id int64, task heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	if a.taskTermErrID == id && a.taskTermErr != "" {
		kit.ErrorRow(c, displayText(a.taskTermErr))
	}
	if a.taskReopenNoteID == id && a.taskReopenNote != "" {
		ui.Text(c, displayText(a.taskReopenNote)).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty().Selectable()
	}
}

// reopenTask asks heya to open task id again; no confirmation, it ends nothing.
func (a *App) reopenTask(id int64) {
	a.taskReopening, a.taskReopenNoteID, a.taskReopenNote = id, 0, ""
	ctx := a.context()
	a.run(func() {
		result, err := a.state.ReopenTask(ctx, id)
		a.uiUpdate(func() {
			if a.taskReopening == id {
				a.taskReopening = 0
			}
			if err == nil && result.Resumed != nil && !*result.Resumed {
				note := result.Note
				if note == "" {
					note = deferredText("taskReopenNewConversation", nil)
				}
				a.taskReopenNoteID, a.taskReopenNote = id, note
			}
		})
	})
}
