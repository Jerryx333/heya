package checkup

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// 体检和反馈: one page in both builds, the check-up and the tools it
// looks at above the feedback box a friend writes in. The owner's build has
// no feedback box and no crash reports.
func (a *Page) View(c *ui.Context, state Snapshot) {
	a.checkupSection(c, state)
	a.host.Toolbox(c)
	if !state.FeedbackEnabled {
		return
	}
	a.feedbackSection(c)
	a.crashReportsSection(c, state.CrashChoice)
}

// checkupSection is 体检: when it ran, its two buttons, then one row per
// check with the fix at the row's right.
func (a *Page) checkupSection(c *ui.Context, state Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	title := locales.SettingsCheckupTitle()
	if clock := a.doctorClock(state.At); clock != "" {
		title += " " + clock
	}
	kit.SettingsSection(c, title, "", func() {
		if kit.OutlineButton(c, locales.SettingsOpenLogs()).Disabled(!state.HasLogs).Clicked() {
			a.host.OpenLogs()
		}
		if kit.OutlineButton(c, locales.SettingsRerunCheckup()).Disabled(state.Busy || state.AnswerBusy).Clicked() {
			a.host.RunDoctor()
		}
	}, func() {
		ui.Column(c).Padding(11, 14).Gap(8).FillWidth().Children(func() {
			if state.Busy {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					a.host.Spinner(c)
					ui.Text(c, locales.DoctorRunning()).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
			}
			if state.Err != "" {
				kit.ErrorRow(c, a.host.DisplayText(state.Err))
			}
			if state.AnswerErr != "" {
				kit.ErrorRow(c, a.host.DisplayText(state.AnswerErr))
			}
			if !state.Ran {
				if !state.Busy {
					ui.Text(c, locales.DoctorNote()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
				}
				return
			}
			ui.Text(c, locales.DoctorRan(state.Version)).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
		if !state.Ran {
			return
		}
		for i, check := range state.Checks {
			if i > 0 {
				kit.NavRule(c)
			}
			a.checkupRow(c, check)
		}
	})
}

// checkupRow is one check: its mark, name and one line, and the fix's button
// at the right when there is something to do.
func (a *Page) checkupRow(c *ui.Context, check heyaapi.DoctorCheck) {
	p := kit.Colors(c.Theme().Dark)
	detail := check.Detail
	if detail == "" {
		detail = check.Title
	}
	ui.Row(c).Padding(10, 14).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		mark := ui.Text(c, doctorStatusMark(check.Status)).FontSize(kit.FontBody).Bold().TextColor(doctorStatusColor(p, check.Status)).Shrink(0).Width(markWidth).TextAlign(ui.Center)
		_ = mark
		ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, check.Title).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
			ui.Text(c, detail).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		if check.Status == "fail" || check.Status == "warn" {
			a.host.DoctorAction(c, check)
		}
	})
}

// feedbackSection is 反馈: the box in the page, its diagnostics, the exact
// file that goes, and Send. Sending is the dialog's own sendFeedback.
func (a *Page) feedbackSection(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	kit.SettingsSection(c, locales.ReportFeedbackTitle(), locales.SettingsFeedbackNote(), nil, func() {
		ui.Column(c).Padding(12, 14).Gap(10).FillWidth().Children(func() {
			field := kit.FieldArea(c, &a.feedbackDraft, locales.ReportQuestion(), 5, 10).FillWidth().Label(locales.ReportFeedbackLabel())
			if a.feedbackFocus && !a.feedbackBusy {
				field.AutoFocus()
				a.feedbackFocus = false
			}
			checked := ui.Checkbox(c, &a.feedbackDiag, locales.ReportDiagnostics())
			checked.OnChange(func() {
				if a.feedbackDiag {
					a.runFeedbackDoctor()
					return
				}
				a.feedbackDoctorRan, a.feedbackDoctorErr = false, ""
				a.feedbackDoctorJSON, a.feedbackDoctorChecks = "", nil
			})
			ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
				if kit.AccentTextButton(c, locales.SettingsFeedbackShowPayload()).Clicked() {
					a.feedbackPayload = !a.feedbackPayload
				}
				ui.Spacer(c)
				if a.feedbackBusy {
					ui.Text(c, locales.ReportSending()).FontSize(kit.FontBody).TextColor(p.Ink2)
				}
				label := locales.ReportSend()
				disabled := a.feedbackBusy || a.feedbackDoctorBusy || strings.TrimSpace(a.feedbackDraft) == ""
				if a.feedbackSent {
					label, disabled = locales.SettingsFeedbackSent(), true
					if elapsed := a.host.Now().Sub(a.feedbackSentAt); elapsed >= 2*time.Second {
						a.feedbackSent = false
					} else {
						c.After(2*time.Second - elapsed)
					}
				}
				if kit.PrimaryButton(c, label).Disabled(disabled).Clicked() {
					if a.feedbackDiag && a.feedbackDoctorJSON == "" {
						a.runFeedbackDoctor()
					} else {
						a.SendFeedback()
					}
				}
			})
			if a.feedbackErr != "" {
				kit.ErrorRow(c, a.host.DisplayText(a.feedbackErr))
			}
			ui.Text(c, locales.ReportAnonymous()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			if a.feedbackPayload {
				a.feedbackDoctorView(c)
			}
		})
	})
}

// crashReportsSection is the friend build's crash report switch, kept under
// the feedback box.
func (a *Page) crashReportsSection(c *ui.Context, choice CrashChoice) {
	p := kit.Colors(c.Theme().Dark)
	kit.SettingsSection(c, locales.ReportCrashReports(), "", nil, func() {
		ui.Row(c).Padding(12, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Column(c).Gap(4).Grow(1).Children(func() {
				ui.Text(c, locales.ReportAutomatic()).FontSize(kit.FontBody).TextColor(p.Ink)
				note := a.host.CrashReportDetail()
				if choice == CrashAsk {
					note = locales.ReportDetailAsk()
				}
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			})
			on := choice == CrashOn
			ui.Switch(c, &on).Label(locales.ReportCrashSwitch()).OnChange(func() {
				choice := CrashOff
				if on {
					choice = CrashOn
				}
				a.host.SetCrashChoice(choice)
			})
		})
	})
}

// doctorChecksView lists the checks in the order heya ran them: a status
// mark and its word (never color alone), the title, what was found, and for
// a failure or a warning how to fix it and, when heya names one, a button.
func (a *Page) doctorChecksView(c *ui.Context, checks []heyaapi.DoctorCheck) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(0).FillWidth().Children(func() {
		for i, check := range checks {
			if i > 0 {
				kit.NavRule(c)
			}
			ui.Column(c).Gap(4).Padding(10, 12).FillWidth().Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					color := doctorStatusColor(p, check.Status)
					ui.Text(c, doctorStatusMark(check.Status)).FontSize(kit.FontBody).Bold().TextColor(color).Shrink(0).Width(markWidth).TextAlign(ui.Center)
					ui.Text(c, doctorStatusWord(check.Status)).FontSize(kit.FontCaption).Bold().TextColor(color)
					ui.Text(c, check.Title).FontSize(kit.FontBody).TextColor(p.InkStrong).Grow(1)
				})
				if check.Detail != "" {
					ui.Text(c, check.Detail).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
				}
				if (check.Status == "fail" || check.Status == "warn") && check.Fix != "" {
					ui.Text(c, locales.DoctorFix(check.Fix)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
				}
			})
		}
	})
}

func doctorStatusMark(status string) string {
	switch status {
	case "ok":
		return "✓"
	case "warn":
		return "!"
	case "fail":
		return "×"
	}
	return "–"
}

func doctorStatusWord(status string) string {
	switch status {
	case "ok":
		return locales.DoctorOK()
	case "warn":
		return locales.DoctorWarn()
	case "fail":
		return locales.DoctorFail()
	}
	return locales.DoctorSkip()
}

func doctorStatusColor(p kit.Palette, status string) ui.Color {
	switch status {
	case "ok":
		return p.Online
	case "warn":
		return p.Amber
	case "fail":
		return p.Danger
	}
	return p.Ink3
}

// doctorClock says an ISO time from heya as the page's clock, or "".
func (a *Page) doctorClock(at string) string {
	if at == "" {
		return ""
	}
	parsed, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		return ""
	}
	return a.host.ClockText(parsed.UnixMilli())
}
