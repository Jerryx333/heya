package main

import (
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

var iconUndo = kit.Svg(`<path d="M9 14 4 9l5-5M4 9h10a5 5 0 0 1 0 10h-3"/>`)

func (a *App) taskUndoButton(c *ui.Context, detail *heyaapi.TaskDetail, draft *string, sending bool) {
	offer := detail.Undo
	hint := locales.TasksUndoHint()
	if !offer.Supported {
		hint = taskUndoReason(offer.Reason)
	}
	if a.undoing || sending {
		hint = taskUndoReason("busy")
	} else if *draft != "" || len(a.attachFor(draft).items) > 0 {
		hint = taskUndoReason("draft-present")
	}
	disabled := !offer.Supported || a.undoing || sending || *draft != "" || len(a.attachFor(draft).items) > 0
	button := kit.PressFeedback(c, chipButton(c, iconUndo, locales.TasksUndo(), false, disabled)).Tooltip(hint)
	if button.Clicked() {
		a.undoMenu = !a.undoMenu
	}
	ui.PopoverBase(c, button, &a.undoMenu, func(panel ui.Element) {
		p := kit.Colors(c.Theme().Dark)
		panel.Padding(5).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).MinWidth(300)
		ui.Column(c).Children(func() {
			step := heyaapi.TaskUndo{}
			if offer.Step != nil {
				step = *offer.Step
			}
			step.Mode = "step"
			turn := offer
			if offer.Turn != nil {
				turn = *offer.Turn
			}
			turn.Mode = "turn"
			for _, choice := range []struct {
				title, hint string
				offer       heyaapi.TaskUndo
			}{
				{locales.TasksUndoStep(), locales.TasksUndoStepHint(), step},
				{locales.TasksUndoTurn(), locales.TasksUndoTurnHint(), turn},
			} {
				if !choice.offer.Supported {
					menuItemOff(c, choice.title, taskUndoReason(choice.offer.Reason))
					continue
				}
				if menuItem(c, choice.title, choice.hint, false, false) {
					a.undoMenu = false
					a.undoTaskChoice(detail, draft, choice.offer)
				}
			}
		})
	})
}

func (a *App) undoTaskChoice(detail *heyaapi.TaskDetail, draft *string, offer heyaapi.TaskUndo) {
	a.undoing = true
	a.run(func() {
		defer a.uiUpdate(func() { a.undoing = false })
		details := strings.Join(offer.Tools, locales.CommonListSeparator())
		if offer.AutoWakeups > 0 {
			details += "\n" + locales.TasksUndoWakeups(offer.AutoWakeups)
		}
		if (len(offer.Tools) > 0 || offer.AutoWakeups > 0) && !a.askDanger(locales.TasksUndo(), locales.TasksUndoWarning(), details, locales.TasksUndo()) {
			return
		}
		result, err := a.state.UndoTask(a.context(), detail.Task.ID, offer)
		if err == nil && (result.Text != "" || len(result.Attachments) > 0 || len(result.Files) > 0) {
			a.uiUpdate(func() {
				// The images and files the message carried come back with its words.
				a.restore(a.attachFor(draft), result)
				if *draft == "" {
					*draft = result.Text
				} else if result.Text != "" {
					*draft = result.Text + "\n" + *draft
				}
				delete(a.taskReplying, detail.Task.ID)
				a.focusTaskReply = true
			})
		}
	})
}

func taskUndoReason(reason string) string {
	switch reason {
	case "task-missing":
		return locales.TasksUndoReasonTaskMissing()
	case "task-inactive":
		return locales.TasksUndoReasonTaskInactive()
	case "remote-unreachable":
		return locales.TasksUndoReasonRemoteUnreachable()
	case "session-missing":
		return locales.TasksUndoReasonSessionMissing()
	case "not-claude":
		return locales.TasksUndoReasonNotClaude()
	case "session-changing":
		return locales.TasksUndoReasonSessionChanging()
	case "session-id-missing":
		return locales.TasksUndoReasonSessionIdMissing()
	case "running-queued":
		return locales.TasksUndoReasonRunningQueued()
	case "no-owner-message":
		return locales.TasksUndoReasonNoOwnerMessage()
	case "owner-prompt-missing":
		return locales.TasksUndoReasonOwnerPromptMissing()
	case "owner-hidden":
		return locales.TasksUndoReasonOwnerHidden()
	case "transcript-missing":
		return locales.TasksUndoReasonTranscriptMissing()
	case "merged-requests":
		return locales.TasksUndoReasonMergedRequests()
	case "owner-not-in-transcript":
		return locales.TasksUndoReasonOwnerNotInTranscript()
	case "no-assistant-step":
		return locales.TasksUndoReasonNoAssistantStep()
	case "step-time-missing":
		return locales.TasksUndoReasonStepTimeMissing()
	case "undo-checking":
		return locales.TasksUndoReasonUndoChecking()
	case "undo-timeout":
		return locales.TasksUndoReasonUndoTimeout()
	case "undo-unavailable":
		return locales.TasksUndoReasonUndoUnavailable()
	case "draft-present":
		return locales.TasksUndoReasonDraftPresent()
	case "busy":
		return locales.TasksUndoReasonBusy()
	default:
		return locales.TasksUndoUnavailable()
	}
}
