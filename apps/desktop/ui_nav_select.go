package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
)

// Choosing what the right column shows: the new task form, the main chat, a
// task, and the card that opens where it is answered ( review moved them
// here; ui_nav.go keeps the rows and their order).

func (a *App) selectNew() {
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = selNew, "", "", false
	a.focusComposer = a.sel
	a.state.CloseTaskView()
}

// newTask is ⌘N: a new task with the caret in its box, also when the form
// was open already and the focus had left the box.
func (a *App) newTask() {
	a.selectNew()
	a.focusNew = true
}

func (a *App) selectChat() {
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = selChat, "", "", false
	a.focusComposer = a.sel
	// The main chat opens at its last message, as a session does (	// 2026-10-29); a card opened from Needs you scrolls to it after this.
	a.chatList.ScrollToEnd()
	a.state.CloseTaskView()
	if !a.historyAsk {
		a.historyAsk = true
		ctx := a.context()
		a.run(func() { a.state.EnsureHistory(ctx) })
	}
}

func (a *App) selectTask(id int64) {
	if a.taskIsland.forget(id) && a.taskIsland.win != nil {
		a.taskIsland.win.Invalidate()
	}
	defer a.updateTray()
	snapshot := a.state.Snapshot()
	keep := int64(0)
	for _, task := range a.reportTasks(snapshot) {
		if task.ID == id {
			keep = id
		}
	}
	a.needsReport = keep
	a.state.ShowTerminal("")
	a.selCard, a.cardFocusKey, a.arrowed = "", "", false
	a.focusComposer = taskSel(id)
	if a.sel == taskSel(id) {
		return
	}
	a.clearTaskTerminalError()
	a.sel = taskSel(id)
	a.taskList = ui.ListState{}
	a.taskList.ScrollToEnd()
	a.openTask(id)
}

// selectCard shows the card where it is answered, and keeps its row chosen.
// A subtask's card opens its parent's page with the subtask's row open, and
// nothing on that page may take the card's row, ring or scroll away.
func (a *App) selectCard(card appstate.Card) {
	defer a.updateTray()
	snapshot := a.state.Snapshot()
	if id := cardOn(card, snapshot.Tasks); id != 0 {
		if child := cardChild(card, snapshot.Tasks); child != 0 {
			a.childOpen[child] = true
			// The card is in the parent's conversation (,
			//): show the page as the owner left the board, and unfold
			// 做完了 if the owner opens the board later.
			a.boardFocusChild[id] = child
			a.selectTask(id)
		} else {
			a.selectTask(id)
		}
	} else {
		a.selectHighlights()
	}
	a.needsReport = 0
	a.selCard = card.Key()
	a.focusEventID = card.EventID
	a.focusUntil = a.now().Add(2 * time.Second)
	a.scrollCard = card.EventID
}
