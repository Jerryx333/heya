package main

import (
	"path/filepath"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/report"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Feedback the AI drafted, Heya for friends' only (decided): when
// the friend complains in the chat or a task goes wrong, heya's AI drafts a
// report (`heya feedback draft`) and heya's `feedback` frame brings it here.
// The card shows everything that would go, as it would go; only 发给开发者
// sends it, to the relay crash reports and Send Feedback use, and 不发 (or
// Escape, or a click outside) sends nothing. The owner's builds have no
// reportURL, so no card: drafts there are never shown.

// aiCard is the draft on the card and the report built from it once, so what
// is sent is what was shown.
type aiCard struct {
	id     int64
	report report.Report
}

// aiCardText is the whole of a report as the card shows it: the words, which
// Heya, system and Mac, and the log lines.
func aiCardText(r report.Report) string {
	var b strings.Builder
	b.WriteString(r.Message)
	b.WriteString(locales.FeedbackCardSystemDetails(orNone(r.App), orNone(r.OS), orNone(r.Model)))
	if log := strings.TrimRight(r.Log, "\n"); log != "" {
		b.WriteString(locales.FeedbackCardRecentLog(strings.Count(log, "\n")+1, log))
	}
	return b.String()
}

func orNone(s string) string {
	if s == "" {
		return locales.FeedbackCardUnavailable()
	}
	return s
}

// aiFeedbackModal is the card, over every page, for the oldest draft not
// settled yet.
func (a *App) aiFeedbackModal(c *ui.Context) {
	if a.state == nil {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	if a.aiSent {
		open := true
		done := false
		kit.ThemedDialog(c, &open, func(panel ui.Element) {
			panel.Label(locales.FeedbackCardSentTitle())
			ui.Column(c).Width(440).Gap(8).Children(func() {
				ui.Text(c, locales.FeedbackCardThanks()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
				ui.Text(c, locales.FeedbackCardSentNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
				ui.Row(c).Justify(ui.End).Padding(12, 0, 0, 0).Children(func() {
					done = kit.PrimaryButton(c, locales.CommonOK()).AutoFocus().Clicked()
				})
			})
		})
		if done || !open {
			a.aiSent = false
		}
		return
	}
	a.readOwed()
	var draft *aiCard
	for _, d := range a.state.FeedbackDrafts() {
		if a.aiSettled[d.ID] {
			continue
		}
		if a.aiCard == nil || a.aiCard.id != d.ID {
			a.aiCard = &aiCard{id: d.ID, report: report.AIFeedback(a.logDir, a.build, d.Text)}
			a.aiErr = ""
		}
		draft = a.aiCard
		break
	}
	if draft == nil {
		a.aiCard = nil
		return
	}
	open, send, drop := true, false, false
	kit.ThemedDialog(c, &open, func(panel ui.Element) {
		panel.Label(locales.FeedbackCardTitle())
		ui.Column(c).Width(520).Gap(10).MinHeight(0).Shrink(1).Children(func() {
			ui.Text(c, locales.FeedbackCardDraftTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.FeedbackCardDraftNote()).
				FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			ui.Scroll(c).FillWidth().MaxHeight(340).Shrink(1).MinHeight(0).Background(p.Card2).Radius(kit.RadiusBox).Border(1, p.Line).Children(func() {
				ui.Text(c, aiCardText(draft.report)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink).LineHeight(1.45).Pretty().Padding(10, 12).FillWidth()
			})
			ui.Text(c, locales.FeedbackCardPrivacy()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			if a.aiErr != "" {
				kit.ErrorRow(c, a.aiErr)
			}
			ui.Row(c).Gap(8).Justify(ui.End).AlignItems(ui.Center).Padding(8, 0, 0, 0).Children(func() {
				if a.aiBusy {
					ui.Text(c, locales.FeedbackCardSending()).FontSize(kit.FontBody).TextColor(p.Ink2)
				}
				drop = kit.OutlineButton(c, locales.FeedbackCardDecline()).Disabled(a.aiBusy).Clicked()
				send = kit.PrimaryButton(c, locales.FeedbackCardSend()).Disabled(a.aiBusy).AutoFocus().Clicked()
			})
		})
	})
	switch {
	case send:
		a.sendAIFeedback(draft)
	case drop || (!open && !a.aiBusy):
		a.settleAIFeedback(draft.id, "dismissed")
	}
}

// owedFile is where what Heya owes heya of drafts is kept: beside the crash
// reports' answer; "" (a test's App) keeps it in memory only.
func (a *App) owedFile() string {
	if a.crashChoiceFile == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.crashChoiceFile), "feedback-owed")
}

// readOwed reads, once a run, the words heya did not take before Heya last
// quit: those drafts stay off the card and heya is told again. On the UI
// thread.
func (a *App) readOwed() {
	if a.aiOwedRead {
		return
	}
	a.aiOwedRead = true
	if path := a.owedFile(); path != "" {
		for id, status := range report.LoadOwed(path) {
			a.settleAIFeedback(id, status)
		}
	}
}

// settleAIFeedback keeps the draft off the card and tells heya, off the UI
// thread. Until heya took it the word is kept in owedFile, so a draft sent
// is never shown, nor sent, again after a restart (codex-sol's review).
func (a *App) settleAIFeedback(id int64, status string) {
	if a.aiSettled == nil {
		a.aiSettled, a.aiOwed = map[int64]bool{}, map[int64]string{}
	}
	a.aiSettled[id], a.aiOwed[id] = true, status
	a.aiCard = nil
	a.saveOwed()
	ctx := a.context()
	a.run(func() {
		err := a.state.SettleFeedback(ctx, id, status)
		if err != nil {
			a.log.Warn("feedback draft not settled", "status", status, "err", err)
			return
		}
		a.uiUpdate(func() {
			if a.aiOwed[id] == status {
				delete(a.aiOwed, id)
				a.saveOwed()
			}
		})
	})
}

func (a *App) saveOwed() {
	if path := a.owedFile(); path != "" {
		if err := report.SaveOwed(path, a.aiOwed); err != nil {
			a.log.Warn("feedback drafts owed", "err", err)
		}
	}
}

// sendAIFeedback sends the card's report as it is, off the UI thread; the
// card stays, with why, when it did not go.
func (a *App) sendAIFeedback(card *aiCard) {
	if a.aiBusy {
		return
	}
	a.aiBusy, a.aiErr = true, ""
	ctx, r, id := a.context(), card.report, card.id
	a.run(func() {
		err := a.sendReport(ctx, r)
		if err != nil {
			a.log.Warn("ai feedback not sent", "err", err)
		} else {
			a.log.Info("ai feedback sent")
		}
		a.uiUpdate(func() {
			a.aiBusy = false
			if err != nil {
				a.aiErr = reportTrouble(err)
				return
			}
			a.aiSent = true
			a.settleAIFeedback(id, "sent")
		})
		a.stateChanged()
	})
}
