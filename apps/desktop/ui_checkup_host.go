package main

import (
	"encoding/json"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"os"
	"heya/apps/desktop/internal/pages/checkup"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/report"
	"time"
)

type checkupHost struct{ a *App }

func (a *App) checkupFeedbackTab(c *ui.Context) {
	a.checkup.View(c, checkup.Snapshot{
		At: a.doctorAt, Err: a.doctorErr, AnswerErr: a.doctorAnswerErr, Version: appVersion,
		Busy: a.doctorBusy, AnswerBusy: a.doctorAnswerBusy, Ran: a.doctorRan, HasLogs: a.logDir != "",
		Checks: a.doctorChecks, FeedbackEnabled: a.reports != "", CrashChoice: a.checkupCrashChoice(),
	})
}
func (h checkupHost) OpenLogs() {
	if err := mygo.Shell.OpenPath(h.a.logDir); err != nil {
		h.a.log.Warn("open log folder", "err", err)
	}
}
func (h checkupHost) RunDoctor()            { h.a.runDoctor(false) }
func (h checkupHost) Spinner(c *ui.Context) { h.a.spinner(c) }
func (h checkupHost) DoctorAction(c *ui.Context, check heyaapi.DoctorCheck) {
	h.a.doctorActionButton(c, check)
}
func (h checkupHost) Toolbox(c *ui.Context) {
	r := h.a.state.Snapshot().Review
	s := h.a.state.Snapshot()
	h.a.toolkit.Local(c, r, reviewShown(s) && s.Review.HasPage("toolkit"))
}
func (checkupHost) ClockText(at int64) string      { return clockText(at) }
func (checkupHost) DisplayText(text string) string { return displayText(text) }
func (checkupHost) CrashReportDetail() string      { return crashReportDetail() }
func (h checkupHost) SetCrashChoice(choice checkup.CrashChoice) {
	switch choice {
	case checkup.CrashOn:
		h.a.setCrashChoice(report.On)
	case checkup.CrashOff:
		h.a.setCrashChoice(report.Off)
	}
}
func (h checkupHost) FeedbackEnabled() bool { return h.a.reports != "" }
func (checkupHost) FeedbackLimit() int      { return report.MaxMessage }
func (checkupHost) FeedbackTooLong() string { return deferredText("reportTooLong", nil) }
func (h checkupHost) Now() time.Time        { return h.a.now() }

func (h checkupHost) ReadDiagnostics(done func(string, []heyaapi.DoctorCheck, string)) {
	a := h.a
	ctx := a.context()
	a.run(func() {
		rep, err := a.callDoctor(ctx, false)
		text := ""
		if err == nil {
			// heya answers with the engine's version; the file also says which
			// Heya App the friend runs.
			rep.AppVersion = appVersion
			var raw []byte
			raw, err = json.Marshal(rep)
			if err == nil {
				home, _ := os.UserHomeDir()
				text, err = report.CleanDiagnostics(raw, home)
			}
		}
		a.uiUpdate(func() {
			if err != nil {
				done("", nil, doctorTrouble(err))
				return
			}
			done(text, rep.Checks, "")
		})
		a.stateChanged()
	})
}
func (h checkupHost) SendFeedback(message string, diagnostics bool, doctor string, done func(string)) {
	a := h.a
	ctx := a.context()
	a.run(func() {
		err := a.sendReport(ctx, report.FeedbackWithDiagnostics(a.logDir, a.build, message, diagnostics, doctor))
		if err != nil {
			a.log.Warn("feedback not sent", "err", err)
		} else {
			a.log.Info("feedback sent")
		}
		a.uiUpdate(func() {
			if err != nil {
				done(reportTroubleMessage(err))
				return
			}
			done("")
		})
		a.stateChanged()
	})
}

func (a *App) checkupCrashChoice() checkup.CrashChoice {
	switch a.crashChoice {
	case report.On:
		return checkup.CrashOn
	case report.Off:
		return checkup.CrashOff
	default:
		return checkup.CrashAsk
	}
}
