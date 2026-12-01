package highlights

import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"
)

type Host interface {
	Loading(*ui.Context)                  // UI thread.
	Todos(*ui.Context, appstate.Snapshot) // UI thread.
	RecheckClaude()
	Refresh()                                                  // UI thread, refreshes in the background.
	Dismiss(heyaapi.HighlightItem)                              // UI thread, dismisses in the background.
	PendingCard(*ui.Context, appstate.Card, appstate.Snapshot) // UI thread.
	FocusRemaining() time.Duration                             // UI thread.
	Markdown(*ui.Context, string)                              // UI thread.
	Clock(int64) string                                        // UI thread.
	Reply(heyaapi.HighlightItem, string, []heyaapi.Task)         // UI thread.
	NewTask(string)                                            // UI thread.
	OpenTask(int64)                                            // UI thread.
	Now() time.Time                                            // UI thread.
}

type Page struct {
	host Host
	open map[string]bool
}

func New(host Host) *Page { return &Page{host: host, open: make(map[string]bool)} }

// Left keeps expanded entries for the next visit.
func (p *Page) Left() {}

func (p *Page) Expand(kind, key string) { p.open["hl/"+kind+"/"+key] = true }

// highlightsPane is the page: its title, then 待处理, 今日简报 and 记录.
func (a *Page) View(c *ui.Context, snapshot appstate.Snapshot, cards []appstate.Card, pageSide float32) {
	h := snapshot.Highlights
	ui.Scroll(c).Grow(1).Padding(28, pageSide).Children(func() {
		ui.Column(c).MaxWidth(760).FillWidth().Margin(0, ui.Auto).Gap(26).Children(func() {
			switch {
			case !h.Ready && h.Err == "":
				a.host.Loading(c)
				a.host.Todos(c, snapshot) // read on its own
				return
			}
			if h.Err != "" {
				kit.ErrorRowWith(c, h.Err, "", func() {
					if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
						a.host.Refresh()
					}
				})
			}
			if !h.Ready {
				a.host.Todos(c, snapshot)
				return
			}
			a.pendingSection(c, snapshot, cards)
			a.host.Todos(c, snapshot) // the to-dos, once the Review group's page
			a.digestSection(c, h.Data.Digests, snapshot.Tasks)
			a.recordSection(c, h.Data.Records, snapshot.Tasks)
		})
	})
	// The cards' expiry and the rings of a card jumped to move on by themselves.
	if wait := a.host.FocusRemaining(); wait > 0 {
		c.After(wait + 10*time.Millisecond)
	}
}

// Heading is a section's title and how many it holds.
func Heading(c *ui.Context, title string, count int) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Baseline).Children(func() {
		ui.Text(c, title).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
		if count > 0 {
			ui.Textf(c, "%d", count).FontSize(kit.FontBody).TextColor(p.Ink3)
		}
	})
}

func emptyLine(c *ui.Context, text string) {
	ui.Text(c, text).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink3).Padding(2, 2)
}

// pendingSection is 待处理: the live alerts (the bars over the window, here
// quietly), the alert messages with 知道了, then the cards.
func (a *Page) pendingSection(c *ui.Context, snapshot appstate.Snapshot, cards []appstate.Card) {
	h := snapshot.Highlights
	live, alerts := h.Data.Pending.Live, h.Data.Pending.Alerts
	ui.Column(c).Gap(10).FillWidth().Children(func() {
		Heading(c, locales.HighlightsPending(), len(live)+len(alerts)+len(cards))
		if len(live)+len(alerts)+len(cards) == 0 {
			emptyLine(c, locales.HighlightsNonePending())
			return
		}
		if len(live)+len(alerts) > 0 {
			kit.NavGroup(c, func() {
				for i, alert := range live {
					if i > 0 {
						kit.NavRule(c)
					}
					a.liveAlertRow(c, alert, h.RecheckFailed)
				}
				for i, item := range alerts {
					if i > 0 || len(live) > 0 {
						kit.NavRule(c)
					}
					a.alertRow(c, item, h, snapshot.Tasks)
				}
			})
		}
		for _, card := range cards {
			a.host.PendingCard(c, card, snapshot)
		}
	})
}

// liveAlertRow is one of the bars over the window: a ring with ! and the
// word for its level, the reason, then the fix.
func (a *Page) liveAlertRow(c *ui.Context, alert heyaapi.Alert, recheckFailed bool) {
	p := kit.Colors(c.Theme().Dark)
	word := locales.HighlightsError()
	if alert.Level == "warn" {
		word = locales.HighlightsWarning()
	}
	ui.Row(c).Padding(11, 14).Gap(10).AlignItems(ui.Start).FillWidth().Children(func() {
		ui.Box(c).Size(18, 18).Radius(9).Border(1.2, p.Ink2).Margin(1, 0, 0, 0).Children(func() {
			ui.Text(c, "!").FontSize(kit.FontCaption).Bold().TextColor(p.Ink2).Margin(ui.Auto)
		})
		ui.Column(c).Gap(3).Grow(1).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				kit.TagText(c, word, p.Ink2, ui.Color{}, p.Line)
				ui.Text(c, alert.Title).FontSize(kit.FontBody).TextColor(p.Ink).Selectable().Grow(1)
			})
			if alert.Fix != "" {
				ui.Text(c, alert.Fix).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty().Selectable()
			}
			if len(alert.Actions) > 0 {
				ui.Row(c).Gap(8).Children(func() {
					if slices.Contains(alert.Actions, "copy-login") && kit.CompactOutlineButton(c, locales.HighlightsCopyLogin()).Clicked() {
						c.WriteClipboard("claude setup-token && heya claude-token set")
					}
					if slices.Contains(alert.Actions, "recheck-claude") && kit.CompactOutlineButton(c, locales.HighlightsRecheck()).Clicked() {
						a.host.RecheckClaude()
					}
				})
				if recheckFailed && slices.Contains(alert.Actions, "recheck-claude") {
					ui.Text(c, locales.HighlightsRecheckFailed()).TextColor(p.Danger)
				}
			}
		})
	})
}

// alertRow is an alert message: its time and first line, which opens to the
// whole text, and 知道了. Open, it takes 回复 and 开新任务 like a digest
// (: an alert asking for a decision had nowhere to be answered). A task's
// scheduled run that flagged a problem  links to its task, and goes by
// its report.
func (a *Page) alertRow(c *ui.Context, item heyaapi.HighlightItem, h appstate.HighlightsView, tasks []heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	key := "hl/alert/" + item.Key()
	open := a.open[key]
	ui.Column(c).FillWidth().Children(func() {
		ui.Row(c).Padding(4, 10, 4, 0).Gap(6).AlignItems(ui.Center).FillWidth().Children(func() {
			fold := ui.ButtonBase(c).Grow(1).Padding(7, 14).Radius(kit.RadiusControl).Label(item.Line).Children(func() {
				ui.Row(c).Gap(10).AlignItems(ui.Baseline).Grow(1).Children(func() {
					ui.Text(c, a.highlightTime(item.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).Width(40)
					if item.Title != "" {
						ui.Text(c, item.Title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
					}
					line := ui.Text(c, item.Line).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
					if !open {
						line.SingleLine()
					}
					ui.Text(c, foldMark(open)).FontSize(kit.FontCaption).TextColor(p.Ink3)
				})
			})
			if fold.Clicked() {
				a.open[key] = !open
			}
			done := kit.CompactOutlineButton(c, locales.HighlightsAcknowledge()).Disabled(h.Dismissing == item.Key())
			if done.Clicked() {
				a.host.Dismiss(item)
			}
		})
		if h.DismissFailed == item.Key() && h.DismissErr != "" {
			ui.Text(c, h.DismissErr).FontSize(kit.FontCaption).TextColor(p.Danger).Padding(0, 14, 6, 64)
		}
		if open && item.Text != "" {
			ui.Column(c).FillWidth().Padding(0, 18, 12, 64).Children(func() {
				a.host.Markdown(c, item.Text)
			})
		}
		if open || item.Task > 0 {
			a.highlightActions(c, item, kit.Fallback(item.Title, locales.HighlightsWarning()), tasks, open, 54)
		}
	})
}

func foldMark(open bool) string {
	if open {
		return "⌄"
	}
	return "›"
}

// digestSection is 今日简报: a card each, its name and first line until
// opened, then the whole text.
func (a *Page) digestSection(c *ui.Context, digests []heyaapi.HighlightItem, tasks []heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(10).FillWidth().Children(func() {
		Heading(c, locales.HighlightsTodayDigests(), len(digests))
		if len(digests) == 0 {
			emptyLine(c, locales.HighlightsNoDigests())
			return
		}
		for _, item := range digests {
			key := "hl/digest/" + item.Key()
			open := a.open[key]
			title := kit.Fallback(item.Title, locales.HighlightsDigest())
			kit.NavGroup(c, func() {
				fold := ui.ButtonBase(c).FillWidth().Padding(12, 14).Label(title).Children(func() {
					ui.Row(c).Gap(10).AlignItems(ui.Start).Grow(1).Children(func() {
						ui.Column(c).Gap(3).Grow(1).Children(func() {
							ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
							if item.Line != "" {
								ui.Text(c, item.Line).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
							}
						})
						ui.Text(c, a.host.Clock(item.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3)
						ui.Text(c, foldMark(open)).FontSize(kit.FontBody).TextColor(p.Ink3)
					})
				})
				if fold.Clicked() {
					a.open[key] = !open
				}
				if open {
					kit.NavRule(c)
					ui.Column(c).FillWidth().Padding(12, 16, 14, 16).Children(func() {
						a.host.Markdown(c, item.Text)
					})
				}
				if open || item.Task > 0 {
					kit.NavRule(c)
					a.highlightActions(c, item, title, tasks, open, 14)
				}
			})
		}
	})
}

// recordSection is 记录: a line each, its time, name and first line, which
// opens to the whole text.
func (a *Page) recordSection(c *ui.Context, records []heyaapi.HighlightItem, tasks []heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(10).FillWidth().Children(func() {
		Heading(c, locales.HighlightsRecords(), len(records))
		if len(records) == 0 {
			emptyLine(c, locales.HighlightsNoRecords())
			return
		}
		kit.NavGroup(c, func() {
			for i, item := range records {
				if i > 0 {
					kit.NavRule(c)
				}
				key := "hl/record/" + item.Key()
				open := a.open[key]
				title := kit.Fallback(item.Title, locales.HighlightsRecords())
				fold := ui.ButtonBase(c).FillWidth().Padding(10, 14).Label(title + " " + item.Line).Children(func() {
					ui.Row(c).Gap(12).AlignItems(ui.Baseline).Grow(1).Children(func() {
						ui.Text(c, a.highlightTime(item.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).Width(40)
						ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().MaxWidth(180)
						line := ui.Text(c, item.Line).FontSize(kit.FontBody).TextColor(p.Ink2).Grow(1)
						if !open {
							line.SingleLine()
						}
						ui.Text(c, foldMark(open)).FontSize(kit.FontCaption).TextColor(p.Ink3)
					})
				})
				if fold.Clicked() {
					a.open[key] = !open
				}
				if open && item.Text != "" {
					ui.Column(c).FillWidth().Padding(0, 18, 12, 66).Children(func() {
						a.host.Markdown(c, item.Text)
					})
				}
				if open {
					a.highlightActions(c, item, title, tasks, true, 66)
				}
			}
		})
	})
}

// highlightActions is the row under a digest or a record: 回复 and
// 开新任务 once it is open, and 「在任务 #N」 for one that ran in a task.
// 回复 answers it where it came from: in its task while the task is still
// on, over the box as a task report is answered; otherwise in 完整记录,
// quoted at the top of the box. 开新任务 opens the new task form with it in
// the box, the owner's words to follow (「可以支持回复吗，有的我
// 希望直接开新任务」).
func (a *Page) highlightActions(c *ui.Context, item heyaapi.HighlightItem, title string, tasks []heyaapi.Task, open bool, left float32) {
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Padding(4, 10, 8, left).Children(func() {
		if open {
			if kit.CompactOutlineButton(c, locales.HighlightsReply()).Clicked() {
				a.host.Reply(item, title, tasks)
			}
			if kit.CompactOutlineButton(c, locales.HighlightsNewTask()).Clicked() {
				a.host.NewTask(highlightTaskPrompt(item, title, Day(item.CreatedAt)))
			}
		}
		if item.Task > 0 {
			a.inTaskLink(c, item.Task)
		}
	})
}

// highlightTaskPrompt starts a task about the entry: its text as data, then
// the owner's words.
func highlightTaskPrompt(item heyaapi.HighlightItem, title, day string) string {
	return locales.HighlightsTaskPrompt(title, day, kit.Fallback(strings.TrimSpace(item.Text), item.Line))
}

// highlightDay is the entry's day and time, for the words it is sent with.
func Day(ms int64) string {
	if ms <= 0 {
		return locales.HighlightsUnknownTime()
	}
	return kit.StampOf(time.UnixMilli(ms), "1/2 15:04")
}

// inTaskLink is 「在任务 #N」 under a scheduled job that ran in a task
//: it opens the task, where the turn and its report are.
func (a *Page) inTaskLink(c *ui.Context, task int64) {
	p := kit.Colors(c.Theme().Dark)
	label := locales.HighlightsInTask(fmt.Sprint(task))
	link := ui.ButtonBase(c).Padding(4, 8).Radius(kit.RadiusControl).Label(label).Children(func() {
		ui.Text(c, label+" ›").FontSize(kit.FontBody).TextColor(p.Ink2)
	})
	if link.Hovered() {
		link.Background(p.Card2)
	}
	if link.Clicked() {
		a.host.OpenTask(task)
	}
}

// highlightTime is HH:MM today, M/D before.
func (a *Page) highlightTime(ms int64) string {
	if ms <= 0 {
		return ""
	}
	at := time.UnixMilli(ms)
	if kit.SameDay(at, a.host.Now()) {
		return kit.ClockOf(at)
	}
	return at.Format("1/2")
}
