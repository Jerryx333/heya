package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo/i18n"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/report"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Crash reports and feedback, Heya for friends' only (decided,
// as Ikaga does): reportURL is where they go, the relay's /v1/reports, which
// scripts/build-dist.sh sets in dist_build.go; the owner's builds have none,
// and neither the question, the menu item nor the Settings tab.
//
// After Heya quit unexpectedly (applog kept its crash logs), the next start
// asks once whether to send the report, over whatever page is open, the
// first-run guide too, where a crash tells most; the answer is kept in
// ~/.config/heya/crash-reports and Settings' Feedback tab switches it. With
// on, the next ones go without asking; one that does not go is tried again
// at the next start. Escape, or a click outside, sends nothing this time and
// keeps no answer. internal/report says what a report holds.
var reportURL string

// reportMirrors are other relays that take reports, by region,
// "cn=https://…/v1/reports": a Mac in that region sends there first,
// then to reportURL, as updates are read (updateOrder).
var reportMirrors string

// reportState is what App keeps for crash reports and feedback: reports is
// where they go, "" for none; sendReport posts one (tests replace it);
// build names this Heya in them; logDir is applog's. crashChoice is the
// answer kept in crashChoiceFile; crashOffer the crash logs the open
// question is about. The feedback dialog: open, its words, whether
// diagnostics go, sending, why it did not go, sent.
type reportState struct {
	reports         string
	sendReport      func(context.Context, report.Report) error
	build           string
	logDir          string
	crashChoiceFile string
	crashChoice     report.Choice
	crashOffer      []string
	crashOfferOpen  bool
	// The check-up: the page's last run and the 「试答一句」 run;
	// doctorCall answers instead of heya in tests. The feedback dialog keeps
	// its own run, the cleaned JSON it shows and sends, and the checks it
	// shows beside it.
	doctorCall       func(context.Context, bool) (heyaapi.DoctorReport, error)
	doctorBusy       bool
	doctorErr        string
	doctorAnswerBusy bool
	doctorAnswerErr  string
	doctorRan        bool
	doctorAt         string
	doctorChecks     []heyaapi.DoctorCheck
	// The card of feedback the AI drafted (ui_feedback_card.go): the draft on
	// it with the report it sends, sending, why it did not go, sent; drafts
	// this run sent or dropped, kept off the card until heya's frame drops them;
	// of those, the ones heya has not taken the word of yet, also kept in
	// feedback-owed beside crashChoiceFile (aiOwedRead: read it this run).
	aiCard     *aiCard
	aiBusy     bool
	aiErr      string
	aiSent     bool
	aiSettled  map[int64]bool
	aiOwed     map[int64]string
	aiOwedRead bool
}

func crashReportDetail() string { return locales.ReportDetail() }

// defaultCrashChoiceFile is ~/.config/heya/crash-reports, by the theme.
func defaultCrashChoiceFile() string {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "crash-reports")
}

// startReports reads the crash reports' answer and deals with the crash
// logs no report took; at start.
func (a *App) startReports() {
	if a.reports == "" {
		return
	}
	a.crashChoice = report.LoadChoice(a.crashChoiceFile)
	choice := a.crashChoice
	a.run(func() { a.checkCrashes(choice) })
}

// helpMenus is Help: 体检… everywhere, Send Feedback… only in a build that sends reports.
func (a *App) helpMenus() []*mygo.MenuItem {
	if a.reports == "" {
		return []*mygo.MenuItem{{Role: mygo.RoleHelp, Submenu: []*mygo.MenuItem{
			{Label: locales.MenuDoctor(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openDoctor() }},
		}}}
	}
	return []*mygo.MenuItem{{Role: mygo.RoleHelp, Submenu: []*mygo.MenuItem{
		{Label: locales.MenuDoctor(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openDoctor() }},
		{Label: locales.MenuSendFeedback(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openFeedback() }},
	}}}
}

// postReport sends r to the relay: the region's first, then the others.
// Off the UI thread (macRegion asks the system).
func (a *App) postReport(ctx context.Context, r report.Report) error {
	return report.SendFirst(ctx, updateOrder(a.reports, reportMirrors, macRegion()), r)
}

// checkCrashes deals with the crash logs no report took, as choice says:
// sends them, leaves them, or asks. Off the UI thread.
func (a *App) checkCrashes(choice report.Choice) {
	if a.logDir == "" {
		return
	}
	names := report.Pending(a.logDir, time.Now()) // file times are the wall clock
	if len(names) == 0 {
		return
	}
	switch choice {
	case report.On:
		a.sendCrashes(names)
	case report.Off:
		a.crashesDone(names)
	default:
		a.uiUpdate(func() { a.crashOffer, a.crashOfferOpen = names, true })
		a.stateChanged()
	}
}

// sendCrashes sends the report of names; one the relay could not take now
// stays for the next start, one it refused does not come back.
func (a *App) sendCrashes(names []string) {
	r := report.Crash(a.logDir, a.build, names)
	err := a.sendReport(a.context(), r)
	switch {
	case err == nil:
		a.log.Info("crash report sent", "logs", len(r.Files))
	case errors.Is(err, report.ErrRejected):
		a.log.Warn("crash report refused", "err", err)
	default:
		a.log.Warn("crash report not sent", "err", err)
		return
	}
	a.crashesDone(names)
}

func (a *App) crashesDone(names []string) {
	if err := report.Done(a.logDir, names); err != nil {
		a.log.Warn("crash reports", "err", err)
	}
}

// setCrashChoice keeps the user's answer; on the UI thread.
func (a *App) setCrashChoice(choice report.Choice) {
	a.crashChoice = choice
	if a.crashChoiceFile == "" {
		return
	}
	if err := report.SaveChoice(a.crashChoiceFile, choice); err != nil {
		a.log.Warn("crash report choice", "err", err)
	}
}

// reportModals are the crash question and the feedback dialog, over every
// page.
func (a *App) reportModals(c *ui.Context) {
	if a.reports == "" {
		return
	}
	a.crashModal(c)
	a.checkup.Modals(c)
	a.aiFeedbackModal(c)
}

// crashModal asks whether to send the crash report: Send is focused, as
// the system's crash dialog has it.
func (a *App) crashModal(c *ui.Context) {
	if len(a.crashOffer) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	send, keep := false, false
	kit.ThemedDialog(c, &a.crashOfferOpen, func(panel ui.Element) {
		panel.Label(locales.ReportCrashed())
		ui.Column(c).Width(400).Gap(8).Children(func() {
			ui.Text(c, locales.ReportAsk()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).LineHeight(1.35).Pretty()
			ui.Text(c, crashReportDetail()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			ui.Text(c, locales.ReportChoiceNote()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			ui.Row(c).Gap(8).Justify(ui.End).Padding(12, 0, 0, 0).Children(func() {
				keep = kit.OutlineButton(c, locales.ReportDontSend()).Clicked()
				send = kit.PrimaryButton(c, locales.ReportSend()).AutoFocus().Clicked()
			})
		})
	})
	if !send && !keep && a.crashOfferOpen {
		return
	}
	names := a.crashOffer
	a.crashOffer, a.crashOfferOpen = nil, false
	switch {
	case send:
		a.setCrashChoice(report.On)
		a.run(func() { a.sendCrashes(names) })
	case keep:
		a.setCrashChoice(report.Off)
		a.run(func() { a.crashesDone(names) })
	default:
		a.run(func() { a.crashesDone(names) })
	}
}

// openFeedback opens Settings → 体检和反馈 and puts the caret in the box
// (: it is a page, not a dialog).
func (a *App) openFeedback() {
	a.showFeedback()
	a.stateChanged()
}

// showFeedback opens Settings' 体检和反馈 with the caret in the feedback box.
// What was written stays until it went.
func (a *App) showFeedback() {
	a.checkup.FocusFeedback()
	a.settingsTab = tabFeedback
	a.selectSettings()
	a.showSettingsWindow()
	a.checkup.PrepareFeedback()
}

// reportTrouble is why a report did not go, for the user.
func reportTrouble(err error) string { return displayText(reportTroubleMessage(err)) }

func reportTroubleMessage(err error) string {
	switch {
	case errors.Is(err, report.ErrTooMany):
		return deferredText("reportTooMany", nil)
	case errors.Is(err, report.ErrBusy):
		return deferredText("reportBusy", nil)
	case errors.Is(err, report.ErrRejected):
		return deferredText("reportRejected", nil)
	}
	return deferredText("reportNetwork", nil)
}

// deferredText keeps a message's identity and arguments, never its language.
// Plain server text passes through unchanged.
func deferredText(key string, args map[string]any) string {
	data, _ := json.Marshal(struct {
		Key  string
		Args map[string]any
	}{key, args})
	return "\x00l10n:" + string(data)
}
func displayText(text string) string {
	if !strings.HasPrefix(text, "\x00l10n:") {
		return text
	}
	var msg struct {
		Key  string
		Args map[string]any
	}
	if json.Unmarshal([]byte(strings.TrimPrefix(text, "\x00l10n:")), &msg) != nil {
		return text
	}
	for key, value := range msg.Args {
		if words, ok := value.(string); ok {
			msg.Args[key] = displayText(words)
		}
	}
	return locales.Catalog.Format(i18n.Locale(), msg.Key, msg.Args)
}
