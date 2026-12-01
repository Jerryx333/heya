package main

import (
	"context"
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// queueBar is what waits to go in, over the box (docs/design.md「打断和排队」).
// The owner's messages can be sent now, taken back into the box, or deleted;
// heya's follow-ups to a task only show. After ■ the queue is Paused: nothing
// goes in until Send now, or the owner writes again.
func (a *App) queueBar(c *ui.Context, view heyaapi.QueueView, draft *string, task bool) {
	if len(view.Items) == 0 {
		if note := a.queueNotes[draft]; note != "" {
			ui.Text(c, displayText(note)).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Danger).Padding(2, 0)
		}
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(2).Padding(6, 8, 6, 12).Radius(kit.RadiusBox).Background(p.Card2).Border(1, p.Line).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Padding(2, 0).Children(func() {
			// What is here has not gone in, and shows nowhere else until it
			// does; what it waits on, as the iPhone says.
			title, hint := queueWords(view, task)
			label := ui.Text(c, title).FontSize(kit.FontCaption).TextColor(p.Ink2)
			if view.Paused {
				label.Tooltip(locales.QueuePausedHint())
			}
			ui.Text(c, hint).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
		})
		for _, item := range view.Items {
			a.queueRow(c, item, draft)
		}
		if note := a.queueNotes[draft]; note != "" {
			ui.Text(c, displayText(note)).FontSize(kit.FontCaption).TextColor(p.Danger).Padding(2, 0)
		}
	})
}

// queueWait is what the queue waits on: the daemon's waiting, an
// older daemon's the turn. No turn open: it goes in now, after the task wakes,
// a few seconds when it slept (on「goes in after
// this turn」with no turn to wait for).
func queueWait(view heyaapi.QueueView) string {
	if view.Paused {
		return "paused"
	}
	switch view.Waiting {
	case "paused", "waking", "step":
		return view.Waiting
	}
	return "turn"
}

// queueWords is the bar's title and hint, the iPhone's words.
func queueWords(view heyaapi.QueueView, task bool) (title, hint string) {
	n := len(view.Items)
	switch queueWait(view) {
	case "paused":
		return locales.QueuePausedCount(n), locales.QueueUnsent()
	case "waking":
		if task {
			return locales.QueueSendingCount(n), locales.QueueWaking()
		}
		return locales.QueueSendingCount(n), locales.QueueWakingMain()
	case "step":
		return locales.QueueCount(n), locales.QueueNextStep()
	}
	return locales.QueueCount(n), locales.QueueAfterTurn()
}

func (a *App) queueRow(c *ui.Context, item heyaapi.QueueItem, draft *string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Key(item.ID).Gap(6).AlignItems(ui.Center).Children(func() {
		if item.From != "owner" {
			kit.TagText(c, assistantNameText(), p.Ink3, ui.Color{}, p.Line)
		}
		ui.Text(c, oneLine(item.Text)).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
		if n := len(item.Attachments) + len(item.Files); n > 0 {
			ui.Text(c, locales.QueueAttachments(n)).FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
		if item.From != "owner" {
			return
		}
		if kit.CompactOutlineButton(c, locales.QueueSendNow()).Tooltip(locales.QueueSendHint()).Clicked() {
			a.sendQueuedNow(item.ID, draft)
		}
		// Its attachments come back into the box with the words.
		if kit.CompactOutlineButton(c, locales.QueueEdit()).Tooltip(locales.QueueEditHint()).Disabled(a.withdrawing).Clicked() {
			a.withdrawQueued(item.ID, draft, draft)
		}
		if kit.CompactOutlineButton(c, locales.QueueDelete()).TextColor(kit.Colors(c.Theme().Dark).Danger).Tooltip(locales.QueueDeleteHint()).Disabled(a.withdrawing).Clicked() {
			a.withdrawQueued(item.ID, nil, draft)
		}
	})
}

func (a *App) sendQueuedNow(id int64, editor *string) {
	delete(a.queueNotes, editor)
	ctx := a.context()
	a.run(func() {
		if err := a.state.SendNow(ctx, id); err != nil {
			a.uiUpdate(func() { a.setQueueNote(editor, err.Error()) })
		}
	})
}

// withdrawQueued takes a message back; with a draft, its text goes into the
// box. A box with words keeps them: the owner sends or clears it first.
func (a *App) withdrawQueued(id int64, draft, editor *string) {
	a.withdrawToDraft(draft, editor, func(ctx context.Context) (heyaapi.Withdrawn, error) { return a.state.Withdraw(ctx, id) })
}

func (a *App) withdrawToDraft(draft, editor *string, withdraw func(context.Context) (heyaapi.Withdrawn, error)) {
	delete(a.queueNotes, editor)
	if draft != nil && (strings.TrimSpace(*draft) != "" || len(a.attachFor(draft).items) > 0) {
		a.setQueueNote(editor, deferredText("queueClearFirst", nil))
		return
	}
	a.withdrawing = true
	ctx := a.context()
	a.run(func() {
		result, err := withdraw(ctx)
		a.uiUpdate(func() {
			a.withdrawing = false
			if err != nil {
				a.setQueueNote(editor, err.Error())
				return
			}
			if draft == nil {
				return
			}
			a.restore(a.attachFor(draft), result)
			// Words typed meanwhile stay; the message comes back after them.
			if strings.TrimSpace(*draft) != "" {
				*draft += "\n\n" + result.Text
			} else {
				*draft = result.Text
			}
		})
	})
}

func (a *App) setQueueNote(editor *string, note string) {
	if a.queueNotes == nil {
		a.queueNotes = make(map[*string]string)
	}
	a.queueNotes[editor] = note
}

func oneLine(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

func (a *App) taskDraft(id int64) *string {
	draft := a.taskDrafts[id]
	if draft == nil {
		draft = new(string)
		a.taskDrafts[id] = draft
	}
	return draft
}
