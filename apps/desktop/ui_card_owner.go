package main

import (
	"fmt"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// cardOn is the task whose page and rows show a card, 0 for the main chat. A
// subtask's card is answered on its top ancestor: the server
// names that parent as the item's task.
func cardOn(card appstate.Card, _ []heyaapi.Task) int64 {
	id := cardTask(card)
	if id == 0 {
		return 0
	}
	if card.Task != nil && *card.Task != 0 {
		id = *card.Task
	}
	return id
}

// cardChild is the subtask a card is about, 0 when it is the task's own.
func cardChild(card appstate.Card, tasks []heyaapi.Task) int64 {
	if cardTask(card) == 0 {
		return 0
	}
	child := cardTask(card)
	if card.Child != nil {
		child = *card.Child
	}
	if child != cardOn(card, tasks) {
		return child
	}
	return 0
}

// childNeedTitle is the title a parent's row carries for the child behind a
// card; "" before the list says it.
func childNeedTitle(tasks []heyaapi.Task, parent, child int64) string {
	for _, task := range tasks {
		if task.ID != parent {
			continue
		}
		for _, need := range task.ChildNeeds {
			if need.ID == child {
				return need.Title
			}
		}
	}
	return ""
}

func cardOwner(card appstate.Card, snapshot appstate.Snapshot) string {
	id := cardOn(card, snapshot.Tasks)
	if id == 0 {
		return locales.NavHighlights()
	}
	for _, task := range snapshot.Tasks {
		if task.ID == id {
			return task.Title
		}
	}
	return locales.NavTask(fmt.Sprint(id))
}
