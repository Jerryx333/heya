package main

import (
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/pages/highlights"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The 要事 page (docs/app-api.md「要事页」,) is where the main
// chat was: what waits on the owner (待处理), today's digests (今日简报) and
// the routine jobs' records (记录), with no box. The main chat itself moved
// into Settings as 完整记录 (fullRecordLink), where it works as before.
const selHighlights = "highlights"

var iconFlag = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22V4"/><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1"/></svg>`))

// selectHighlights opens the page and reads it; from now on the stream's
// frames read it again.
func (a *App) selectHighlights() {
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = selHighlights, "", "", false
	a.state.CloseTaskView()
	ctx := a.context()
	a.run(func() { a.state.OpenHighlights(ctx) })
	if reviewShown(a.state.Snapshot()) {
		a.run(func() { a.state.RefreshTodos(ctx) })
	}
}

// highlightsRow is the page's row at the top of the left column, where Main
// chat was: how much waits, once the page was read.
func (a *App) highlightsRow(c *ui.Context, snapshot appstate.Snapshot, waiting bool) {
	p := kit.Colors(c.Theme().Dark)
	row := a.navRow(c, selHighlights)
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Start).Grow(1).Children(func() {
			navIcon(c, iconFlag, false)
			ui.Column(c).Gap(2).Grow(1).Children(func() {
				ui.Text(c, locales.HighlightsTitle()).FontSize(kit.FontBody).TextColor(p.Ink)
				if line := highlightsNavLine(snapshot); line != "" {
					ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				}
				if waiting {
					ui.Row(c).Children(func() { pill(c, locales.HighlightsNeedsYou(), true) })
				}
			})
			shortcutChip(c, shortcutSymbols(a.shortcut("highlights"))).AlignSelf(ui.Center)
		})
	})
	if row.Clicked() {
		a.selectHighlights()
	}
}

func highlightsNavLine(snapshot appstate.Snapshot) string {
	h := snapshot.Highlights
	// Not read until the page opens: a line saying what it is, so the title
	// does not sit alone at the top.
	// Its three parts while nothing waits ( 第 1 批: 今天 and 成果 are in it now).
	if n := highlightsWaiting(snapshot); n > 0 {
		if len(h.Data.Pending.Live)+len(h.Data.Pending.Alerts) > 0 {
			return locales.HighlightsWarning() + " · " + locales.HighlightsPendingCount(n)
		}
		return locales.HighlightsPendingCount(n)
	}
	_ = h
	if len(achievementsShown(snapshot)) == 0 {
		return locales.HighlightsPartsNoOutputs() // 成果 only on heya's own Mac
	}
	return locales.HighlightsParts()
}

// highlightCards are the approvals and questions no task owns, answered here
// with the chat's own cards: the page's list, as the left column knows them
// (an answered one leaves at once), then any the left column has that the
// page's last read did not.
func highlightCards(snapshot appstate.Snapshot) []appstate.Card {
	open, known := map[string]appstate.Card{}, map[string]bool{}
	for _, card := range snapshot.Pending {
		known[card.Key()] = true
		// A question's answered parts stay, ticked, until it is done, as in the chat.
		if card.Status == "" && cardTask(card) == 0 {
			open[card.Key()] = card
		}
	}
	var cards []appstate.Card
	shown := map[string]bool{}
	for _, item := range snapshot.Highlights.Data.Pending.Cards {
		card := appstate.Card{PendingItem: item}
		key := card.Key()
		if live, ok := open[key]; ok {
			card = live
		} else if cardTask(card) != 0 || snapshot.PendingReady || known[key] {
			continue
		}
		if !shown[key] {
			shown[key] = true
			cards = append(cards, card)
		}
	}
	for _, card := range snapshot.Pending {
		if _, ok := open[card.Key()]; ok && !shown[card.Key()] {
			cards = append(cards, card)
		}
	}
	return cards
}

// replyHighlight puts the entry over the box it is answered in.
func (a *App) replyHighlight(item heyaapi.HighlightItem, title string, tasks []heyaapi.Task) {
	if item.Task > 0 && item.Ref != "" && highlightTaskActive(tasks, item.Task) {
		a.taskReplying[item.Task] = &heyaapi.TaskReply{Ref: item.Ref, Kind: "report", At: item.CreatedAt, Text: strings.Join(strings.Fields(item.Text), " ")}
		a.selectTask(item.Task)
		return
	}
	a.chatDraft = withQuote(highlightQuote(item, title, highlights.Day(item.CreatedAt)), strings.TrimLeft(a.chatDraft, "\n"))
	a.selectChat()
}

// highlightTaskActive says whether the task the entry ran in still takes
// words: a closed one cannot be answered, so the reply goes to heya.
func highlightTaskActive(tasks []heyaapi.Task, id int64) bool {
	for _, task := range tasks {
		if task.ID == id {
			return taskActive(task.Status)
		}
	}
	return false
}

// highlightQuote is what a reply in 完整记录 quotes: where it is from, then
// its text.
func highlightQuote(item heyaapi.HighlightItem, title, day string) string {
	return strings.TrimSpace(locales.HighlightsQuote(title, day, kit.Fallback(strings.TrimSpace(item.Text), item.Line)))
}

// chatShows drops the kinds this client does not know, and the decisions,
// which belong on the card rather than in the chat. A task's approval is
// no longer copied into 完整记录: it is answered in the task and in
// Needs you.
func chatShows(event heyaapi.Event) bool {
	switch event.Kind {
	case "in", "session":
		return true
	case "out":
		return event.Type != "approval" || event.Approval == nil || event.Approval.Task == nil
	default:
		return false
	}
}

// openHighlights shows the 要事 page in the main window (⌘1; it was the
// main chat until).
func (a *App) openHighlights() {
	a.openMain()
	a.uiUpdate(a.selectHighlights)
}
