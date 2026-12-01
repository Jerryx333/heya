package main

import (
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// dialogAsk is a yes-or-cancel question over the main window. It waits for
// the answer, so it is asked from a.run, never on the UI thread; without a
// main window there is nothing to ask over, and the answer is no.
func (a *App) dialogAsk(title, message, detail, yes string) bool {
	return a.dialogQuestion(kit.Question{Title: title, Message: message, Detail: detail, Yes: yes})
}

// askDanger asks about an irreversible action, always focusing Cancel.
// Headless tests retain the same answer seam as askText.
func (a *App) askDanger(title, message, detail, yes string) bool {
	if a.mainWindow() == nil {
		return a.ask(title, message, detail, yes)
	}
	return a.dialogQuestion(kit.Question{Title: title, Message: message, Detail: detail, Yes: yes, Danger: true})
}

// dialogConfirm is dialogAsk with the action focused: Return answers yes.
func (a *App) dialogConfirm(title, message, detail, yes string) bool {
	return a.dialogQuestion(kit.Question{Title: title, Message: message, Detail: detail, Yes: yes, ReturnYes: true})
}

func (a *App) dialogQuestion(q kit.Question) bool {
	if a.mainWindow() == nil {
		return false
	}
	answer := make(chan bool, 1)
	q.Answer = func(yes bool) { answer <- yes }
	a.uiUpdate(func() { a.showQuestion(q) })
	a.stateChanged()
	return <-answer
}

// askText keeps a local confirmation's arguments until the dialog is drawn,
// so an already open question follows language changes. Without a native
// window, ask retains the existing confirmation seam used by headless tests.
func (a *App) askText(text func() kit.Question) bool {
	if a.mainWindow() == nil {
		q := text()
		return a.ask(q.Title, q.Message, q.Detail, q.Yes)
	}
	return a.dialogQuestion(kit.Question{Text: text})
}

// showQuestion opens q. While another is open, that one stays and q is
// answered no, so the dialog never changes under the pointer.
func (a *App) showQuestion(q kit.Question) {
	if a.asking != nil {
		q.Answer(false)
		return
	}
	a.asking, a.askingOpen = &q, true
}

// dropQuestion answers the open question no, as a page without the
// dialog takes the main window.
func (a *App) dropQuestion() {
	if q := a.asking; q != nil {
		a.asking, a.askingOpen = nil, false
		q.Answer(false)
	}
}

// questionModal shows the open question over everything, Settings too. As
// the system alert did, Cancel has the focus, so Return cancels, unless the
// question asks Return to answer yes. Danger always focuses Cancel;
// Escape or a click outside is no.
func (a *App) questionModal(c *ui.Context) {
	q := a.asking
	if q == nil {
		return
	}
	if q.Text != nil {
		labels := q.Text()
		labels.Answer, labels.ReturnYes = q.Answer, q.ReturnYes
		labels.Danger = labels.Danger || q.Danger
		q = &labels
	}
	p := kit.Colors(c.Theme().Dark)
	answered, yes := false, false
	kit.ThemedDialog(c, &a.askingOpen, func(panel ui.Element) {
		panel.Label(q.Title).Width(384)
		ui.Column(c).FillWidth().Gap(8).Children(func() {
			title := q.Title
			if title == "" {
				title = q.Message
			}
			ui.Text(c, title).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).LineHeight(1.35).Pretty()
			if q.Title != "" && q.Message != "" {
				ui.Text(c, q.Message).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			}
			if q.Detail != "" {
				ui.Text(c, q.Detail).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			}
			ui.Row(c).Gap(8).Justify(ui.End).Padding(12, 0, 0, 0).Children(func() {
				cancel := kit.OutlineButton(c, kit.CancelLabel(q.Yes))
				makeAction := kit.PrimaryButton
				if q.Danger {
					makeAction = kit.DangerButton
				}
				action := makeAction(c, q.Yes)
				if q.ReturnYes && !q.Danger {
					action.AutoFocus()
				} else {
					cancel.AutoFocus()
				}
				if cancel.Clicked() {
					answered = true
				}
				if action.Clicked() {
					answered, yes = true, true
				}
			})
		})
	})
	if answered || !a.askingOpen {
		a.asking, a.askingOpen = nil, false
		q.Answer(yes)
	}
}
