package main

import (
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// cardView is one pending card: an approval, a question, or a plan. It is
// warm white with a hairline, no side bar; the answer goes only through its
// buttons and fields. `source` is its first line, who asks and when; a task's
// own page leaves it out, the task's title is right above (// 「把任务那行也就是第一行去掉」).
func (a *App) cardView(c *ui.Context, card appstate.Card, snapshot appstate.Snapshot, source bool) {
	p := kit.Colors(c.Theme().Dark)
	key := card.Key()
	box := ui.Column(c).Gap(8).Padding(14).Radius(kit.RadiusBox).Background(p.Card)
	if a.focusEventID != 0 && a.focusEventID == card.EventID {
		box.Border(1.5, p.Accent)
	} else {
		box.Border(1, p.Line)
	}
	box.Children(func() {
		if source {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				if card.Answered {
					ui.Icon(c, kit.IconCheck).FontSize(11).TextColor(p.Ink2)
				}
				ui.Text(c, cardSource(card)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine().Grow(1)
				ui.Text(c, clockText(card.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
			})
		}
		switch {
		case card.Target == "approval":
			a.approvalBody(c, card, key)
		case card.Question != nil && card.Question.Kind == "plan":
			a.planBody(c, card, key)
		default:
			a.questionBody(c, card, key)
		}
	})
}

func (a *App) approvalBody(c *ui.Context, card appstate.Card, key string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, cardHeading(card)).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
	if summary := cardSummary(card); summary != "" {
		ui.Text(c, summary).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.35).Pretty()
	}
	// What the step would do, without 「为什么要批：」 in front (	// 「车轱辘话，做小点」): the heading names the rule, this line says what it costs.
	if card.Approval != nil && strings.TrimSpace(card.Approval.Why) != "" {
		ui.Text(c, strings.TrimSpace(card.Approval.Why)).
			FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
	}
	if lines, plain := approvalLines(card); plain {
		for _, line := range lines {
			ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.35).Pretty().Selectable()
		}
	} else if card.Approval != nil && card.Approval.Preview != "" {
		a.preview(c, card.Approval.Preview, key)
	}
	if card.ExpiresAt > 0 {
		ui.Text(c, expiryText(card.ExpiresAt, a.now())).FontSize(kit.FontCaption).TextColor(p.Ink3)
	}
	if !card.Open() {
		resultLine(c, outcomeText(card.Status, card.StatusText, true))
		return
	}
	if card.Error != "" {
		kit.ErrorRow(c, card.Error)
	}
	a.approvalControls(c, card, key, false)
}

func (a *App) approvalControls(c *ui.Context, card appstate.Card, key string, island bool) {
	busy := card.Submitting || a.approvalSubmitting(card.ID)
	secondary := func(label string) ui.Element {
		if island {
			return islandAction(c, label, false)
		}
		return kit.OutlineButton(c, label)
	}
	ui.Row(c).Gap(8).Padding(2, 0, 0, 0).Children(func() {
		reject := secondary(locales.CardsReject())
		if !island {
			a.firstControl(reject, key)
		}
		if reject.Disabled(busy).Clicked() {
			a.rejectOpen[key] = !a.rejectOpen[key]
			c.Invalidate()
		}
		approve := kit.PrimaryButton(c, locales.CardsApprove()).Disabled(busy)
		if island {
			approve.Height(32).Radius(16)
		}
		if approve.Clicked() {
			a.approve(card, true, "")
			c.Invalidate()
		}
	})
	if a.rejectOpen[key] {
		reason := a.rejectReason[key]
		ui.Column(c).Gap(6).Children(func() {
			field := kit.FieldInput(c, &reason, locales.CardsReasonHint()).Disabled(busy)
			if island {
				field.Label(locales.CardsReasonHint()).Background(islandTrack).TextColor(islandInk).PlaceholderColor(islandMuted)
			} else {
				a.leaveOnEscape(c, field, reason)
			}
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				if secondary(locales.CardsCancel()).Disabled(busy).Clicked() {
					a.rejectOpen[key] = false
					c.Invalidate()
				}
				if secondary(locales.CardsRejectWithReason()).Disabled(busy).Clicked() {
					a.rejectOpen[key] = false
					a.approve(card, false, reason)
					c.Invalidate()
				}
			})
		})
		a.rejectReason[key] = reason
	}
}

// preview is the command or diff, monospaced, folded to six lines until the
// owner opens it.
func (a *App) preview(c *ui.Context, text, key string) {
	p := kit.Colors(c.Theme().Dark)
	open := a.previewOpen[key]
	ui.Column(c).Gap(4).Children(func() {
		view := ui.Text(c, text).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink).
			LineHeight(1.45).Selectable().Padding(8, 10).Radius(kit.RadiusControl).Background(p.Card2)
		if !open {
			view.MaxLines(6).Ellipsis("…")
		}
		if previewLong(text) {
			label := locales.ChatShowAll()
			if open {
				label = locales.ChatShowLess()
			}
			if kit.CompactOutlineButton(c, label).Clicked() {
				a.previewOpen[key] = !open
			}
		}
	})
}

// approvalLines is what a command would delete and send, one plain line each,
// when the server lays it out (: no command on the card).
// Other tools keep their preview: a diff, a file's lines, a draft.
func approvalLines(card appstate.Card) ([]string, bool) {
	if card.Approval == nil || card.Approval.Tool != "Bash" || card.Approval.Detail == nil {
		return nil, false
	}
	var lines []string
	// A line's leading spaces are its own (an indented line of a message to
	// send); only trailing ones go.
	for _, line := range strings.Split(*card.Approval.Detail, "\n") {
		if line = strings.TrimRight(line, " \t\r"); strings.TrimSpace(line) != "" {
			lines = append(lines, line)
		}
	}
	return lines, true
}

func previewLong(text string) bool {
	return strings.Count(text, "\n") >= 6 || len([]rune(text)) > 360
}

func (a *App) questionBody(c *ui.Context, card appstate.Card, key string) {
	p := kit.Colors(c.Theme().Dark)
	// A long question (the stop notice's: what was done, what is unsure) is
	// a heading line and then its lines as text, lists laid out, not one
	// block in bold ( 细节普查).
	heading, rest := questionParts(cardHeading(card))
	ui.Text(c, heading).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).LineHeight(1.4).Pretty()
	if rest != "" {
		a.markdownView(c, rest, false)
	}
	if !card.Open() {
		delete(a.cardDraft, key) // answered: nothing left to keep
		delete(a.cardFiles, key)
		resultLine(c, outcomeText(card.Status, card.StatusText, false))
		return
	}
	if card.Error != "" {
		kit.ErrorRow(c, card.Error)
	}
	multi := card.Question != nil && card.Question.Item.MultiSelect
	var options []heyaapi.QuestionOption
	if card.Question != nil {
		options = card.Question.Item.Options
	}
	chosen := a.multiPick[key]
	for i, option := range options {
		selected := chosen[i]
		row := ui.ButtonBase(c).Padding(9, 12).Radius(kit.RadiusControl).Border(1, p.ButtonLine)
		if i == 0 {
			a.firstControl(row, key)
		}
		if selected {
			row.Background(p.AccentSoft)
		}
		row.Children(func() {
			// FillWidth: every option's words start at the left, short or long.
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
				if multi {
					box := ui.Box(c).Size(15, 15).Radius(4).Border(1, p.ButtonLine)
					if selected {
						box.Background(p.Accent).Border(0, ui.Color{})
					}
				}
				ui.Column(c).Gap(2).Grow(1).Children(func() {
					ui.Text(c, option.Label).FontSize(kit.FontBody).TextColor(p.Ink)
					if option.Description != "" {
						ui.Text(c, option.Description).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.35).Pretty()
					}
				})
			})
		})
		if row.Clicked() && !card.Submitting {
			if multi {
				if chosen == nil {
					chosen = map[int]bool{}
				}
				chosen[i] = !chosen[i]
				a.multiPick[key] = chosen
			} else {
				a.answer(card, heyaapi.SelectedAnswer(card.SubIndex(), i))
			}
		}
	}
	if multi {
		count := 0
		for _, on := range chosen {
			if on {
				count++
			}
		}
		if kit.PrimaryButton(c, locales.CardsSubmit()).Disabled(card.Submitting || count == 0).Clicked() {
			selected := make([]int, 0, count)
			for i := range options {
				if chosen[i] {
					selected = append(selected, i)
				}
			}
			a.answer(card, heyaapi.SelectedAnswer(card.SubIndex(), selected...))
		}
	}
	draft := a.cardDraft[key]
	files := a.cardAttach(key)
	a.attachStrip(c, files)
	ui.Row(c).Gap(8).AlignItems(ui.End).Children(func() {
		if kit.IconButton(c, iconClip, locales.CardsAttach()).Disabled(card.Submitting).Clicked() {
			a.chooseFiles(files)
		}
		field := a.leaveOnEscape(c, kit.FieldInput(c, &draft, locales.CardsOtherAnswer()).Grow(1), draft)
		field.OnPaste(func(text string) bool { return text == "" && a.pasted(files) })
		if len(options) == 0 {
			a.firstControl(field, key)
		}
		ids, ready := files.ready()
		if kit.PrimaryButton(c, locales.CardsSend()).Disabled(card.Submitting || !ready || strings.TrimSpace(draft) == "" && len(ids) == 0).Clicked() {
			answer := heyaapi.TextAnswer(card.SubIndex(), draft)
			answer.Attachments = ids
			a.answer(card, answer)
		}
	})
	a.cardDraft[key] = draft
}

// questionParts splits a question at its first line break: the first line
// is the heading, the rest is shown as text under it, each of its lines a
// line of its own (Markdown would run single breaks together), a list's
// items kept together.
func questionParts(question string) (heading, rest string) {
	question = strings.TrimSpace(question)
	heading, rest, _ = strings.Cut(question, "\n")
	rest = strings.TrimSpace(rest)
	// Text already laid out as Markdown blocks (code, a table, a blank line
	// between paragraphs) is left as written.
	if strings.Contains(rest, "```") || strings.Contains(rest, "~~~") || strings.Contains(rest, "\n\n") || markdownTable(rest) {
		return strings.TrimSpace(heading), rest
	}
	var out strings.Builder
	item := func(line string) bool {
		trimmed := strings.TrimSpace(line)
		return strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ")
	}
	inList := false // the line before was a list's item or went on one
	for _, line := range strings.Split(rest, "\n") {
		line = strings.TrimRight(line, " \t\r")
		goesOn := strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")
		if out.Len() > 0 {
			if item(line) && inList || goesOn {
				out.WriteString("\n") // a list's next item, or a line that goes on the one before
			} else {
				out.WriteString("\n\n")
			}
		}
		out.WriteString(line)
		inList = item(line) || goesOn && inList
	}
	return strings.TrimSpace(heading), out.String()
}

// markdownTable is whether text has a table: a line of | under a line with
// one, with or without the bars at the ends.
func markdownTable(text string) bool {
	lines := strings.Split(text, "\n")
	for i := 1; i < len(lines); i++ {
		rule := strings.Trim(strings.TrimSpace(lines[i]), "|")
		if strings.Contains(lines[i-1], "|") && rule != "" && strings.Trim(rule, "-:| ") == "" && strings.Contains(rule, "-") {
			return true
		}
	}
	return false
}

// cardAttach is the pictures and files for a card's answer in words,
// uploaded as the composer's are; they go with the answer and are dropped once the card is settled.
func (a *App) cardAttach(key string) *attachDraft {
	d := a.cardFiles[key]
	if d == nil {
		d = &attachDraft{}
		a.cardFiles[key] = d
	}
	return d
}

func (a *App) planBody(c *ui.Context, card appstate.Card, key string) {
	if card.Question != nil {
		a.markdownView(c, card.Question.Item.Question, false)
	}
	if !card.Open() {
		delete(a.cardDraft, key) // answered: nothing left to keep
		delete(a.cardFiles, key)
		resultLine(c, outcomeText(card.Status, card.StatusText, false))
		return
	}
	if card.Error != "" {
		kit.ErrorRow(c, card.Error)
	}
	draft := a.cardDraft[key]
	files := a.cardAttach(key)
	ui.Column(c).Gap(8).Children(func() {
		a.attachStrip(c, files)
		field := a.firstControl(a.leaveOnEscape(c, kit.FieldArea(c, &draft, locales.CardsChangeHint(), 1, 4), draft), key)
		field.OnPaste(func(text string) bool { return text == "" && a.pasted(files) })
		ui.Row(c).Gap(8).Children(func() {
			if kit.IconButton(c, iconClip, locales.CardsAttach()).Disabled(card.Submitting).Clicked() {
				a.chooseFiles(files)
			}
			ids, ready := files.ready()
			if kit.OutlineButton(c, locales.CardsRevise()).Disabled(card.Submitting || !ready || strings.TrimSpace(draft) == "" && len(ids) == 0).Clicked() {
				answer := heyaapi.PlanAnswer(card.SubIndex(), false, draft)
				answer.Attachments = ids
				a.answer(card, answer)
			}
			if kit.PrimaryButton(c, locales.CardsGo()).Disabled(card.Submitting).Clicked() {
				a.answer(card, heyaapi.PlanAnswer(card.SubIndex(), true, ""))
			}
		})
	})
	a.cardDraft[key] = draft
}

// firstControl gives the card's first answer the focus that Enter on its
// row in the left column asked for.
func (a *App) firstControl(e ui.Element, key string) ui.Element {
	if key == a.cardFocusKey {
		e.Bind(&a.cardFocus)
	}
	return e
}

// resultLine is how a settled card reads.
func resultLine(c *ui.Context, text string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty().
		Padding(7, 10).Radius(kit.RadiusControl).Background(p.Card2)
}

func (a *App) approvalSubmitting(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.approvalsInFlight[id]
}

func (a *App) approve(card appstate.Card, approve bool, reason string) {
	ctx := a.context()
	id := card.ID
	a.mu.Lock()
	if a.approvalsInFlight[id] {
		a.mu.Unlock()
		return
	}
	// An older frame may still show the card after an answer has succeeded.
	if !slices.ContainsFunc(a.state.Snapshot().Pending, func(pending appstate.Card) bool {
		return pending.ID == id && pending.Target == "approval" && pending.Open() && !pending.Submitting
	}) {
		a.mu.Unlock()
		return
	}
	if a.approvalsInFlight == nil {
		a.approvalsInFlight = make(map[string]bool)
	}
	a.approvalsInFlight[id] = true
	a.mu.Unlock()

	a.run(func() {
		if approve {
			_ = a.state.Approve(ctx, id)
		} else {
			_ = a.state.Reject(ctx, id, reason)
		}
		a.mu.Lock()
		delete(a.approvalsInFlight, id)
		a.mu.Unlock()
		a.invalidateWindows()
	})
}

func (a *App) answer(card appstate.Card, answer heyaapi.QuestionAnswer) {
	ctx := a.context()
	id, index := card.ID, card.SubIndex()
	a.run(func() { _ = a.state.AnswerQuestion(ctx, id, index, answer) })
}
