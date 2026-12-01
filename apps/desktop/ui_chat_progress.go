package main

import (
	"fmt"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"time"

	"github.com/egoist/mygo/ui"
)

// chatFooter is the round's progress over the box. While heya works, an
// empty box's button is ■, which sends /stop; words go in the queue.
func (a *App) chatFooter(c *ui.Context, snapshot appstate.Snapshot) {
	_, _, _, canStop := progressText(snapshot.Progress, a.now())
	ui.Column(c).Padding(0, 28, 16, 28).Gap(8).Children(func() {
		for _, card := range a.unlistedChatCards(snapshot) {
			a.cardView(c, card, snapshot, true)
		}
		a.progressRow(c, snapshot)
		a.queueBar(c, snapshot.Queue.Main, &a.chatDraft, false)
		a.composerView(c, composer{
			draft:       &a.chatDraft,
			placeholder: locales.ChatProgressMessage(),
			minLines:    2,
			maxLines:    8,
			autoFocus:   true,
			enabled:     true,
			working:     snapshot.Progress.Running(),
			chips: func() {
				// The main session always works in heya's own home.
				fixedChip(c, kit.IconFolder, locales.ChatProgressHome(), false)
				if main := snapshot.MainSeat; main != nil {
					fixedChip(c, nil, modelEffort(main.Model, main.Effort, kit.Fallback(accountName(main.Label), main.Seat)), false)
				}
			},
			stop: func() {
				if canStop {
					a.sendChat("/stop")
				}
			},
			attach: true,
			asks:   quickAsks(),
			send:   a.chatSend,
		})
		if a.chatSendErr != "" {
			kit.ErrorRow(c, a.chatSendErr)
		}
		a.dispatchStatus(c, snapshot, heyaapi.DispatchOwner{Kind: "main"})
	})
}

// progressRow is the current round under the last message.
func (a *App) progressRow(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	line, indicator, relays, _ := progressText(snapshot.Progress, a.now())
	if line == "" && len(relays) == 0 {
		return
	}
	ui.Column(c).Gap(4).Padding(8, 0, 0, 0).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			a.progressMark(c, indicator, p)
			ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.35).Pretty().Grow(1)
		})
		for _, relay := range relays {
			ui.Text(c, relay).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.35).Pretty().Padding(0, 0, 0, 22)
		}
	})
}

// progressMark is the round's mark: a spinner while it works, a small dot
// otherwise. Status is a dot, never a block of colour.
func (a *App) progressMark(c *ui.Context, indicator string, p kit.Palette) {
	switch indicator {
	case "spinner":
		a.spinner(c)
	case "waiting":
		kit.Dot(c, p.Amber, 7)
	case "failed":
		kit.Dot(c, p.Danger, 7)
	case "stopped", "paused":
		ui.Icon(c, kit.IconStop).FontSize(11).TextColor(p.Ink2)
	default:
		ui.Icon(c, kit.IconCheck).FontSize(11).TextColor(p.Ink2)
	}
}

// progressText is the one line for the current round, in the iOS App's words.
func progressText(progress appstate.Progress, now time.Time) (line, indicator string, relays []string, canStop bool) {
	if progress.Empty() {
		return "", "", nil, false
	}
	elapsed := int64(0)
	if progress.StartedAt > 0 {
		elapsed = max(0, now.UnixMilli()-progress.StartedAt)
	}
	spent := int64(0)
	if progress.StartedAt > 0 && progress.EndedAt > 0 {
		spent = max(0, progress.EndedAt-progress.StartedAt)
	}
	switch progress.Phase {
	case "working":
		indicator, canStop = "spinner", true
		summary := ""
		if progress.Step != nil {
			summary = progress.Step.Summary
		}
		line = locales.ChatProgressWorking(fmt.Sprint(progress.StartedAt > 0), m1Duration(elapsed, false), fmt.Sprint(summary != ""), summary)
	case "waiting":
		indicator, canStop = "waiting", true
		waiting := locales.ChatProgressWaiting()
		if progress.Waiting != nil && progress.Waiting.Summary != "" {
			waiting = progress.Waiting.Summary
		}
		line = locales.ChatProgressWaitingSince(waiting, fmt.Sprint(progress.StartedAt > 0), m1Duration(elapsed, false))
	case "done", "paused", "uncertain":
		switch {
		case progress.Interrupted:
			indicator, line = "stopped", locales.ChatProgressInterrupted()
		case progress.Phase == "done":
			indicator, line = "done", locales.ChatProgressDone(fmt.Sprint(spent > 0), m1Duration(spent, true))
		case progress.Phase == "paused":
			indicator, line = "paused", locales.ChatProgressPaused()
		default:
			indicator, line = "failed", locales.ChatProgressFailed()
		}
	default:
		return "", "", nil, false
	}
	shown := min(len(progress.Relays.First), 5)
	for _, relay := range progress.Relays.First[:shown] {
		relays = append(relays, relay)
	}
	if progress.Relays.Total > shown {
		relays = append(relays, locales.ChatProgressMoreRelays(progress.Relays.Total-shown))
	}
	return line, indicator, relays, canStop
}

// m1Duration preserves the source wording and formats this batch's durations
// at display time. ui_format.go's other callers migrate with their own pages.
func m1Duration(ms int64, finished bool) string {
	seconds := max(int64(0), ms/1000)
	if seconds < 60 {
		return locales.ChatProgressSeconds(int(seconds))
	}
	if seconds < 3600 {
		minutes, rest := int(seconds/60), int(seconds%60)
		if !finished || rest == 0 {
			return locales.ChatProgressMinutes(minutes)
		}
		return locales.ChatProgressMinutesSeconds(minutes, rest)
	}
	hours, minutes := int(seconds/3600), int((seconds%3600)/60)
	if minutes == 0 {
		return locales.ChatProgressHours(hours)
	}
	return locales.ChatProgressHoursMinutes(hours, minutes)
}
