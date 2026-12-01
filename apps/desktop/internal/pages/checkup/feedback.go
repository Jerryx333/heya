package checkup

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strings"
)

// feedbackModal is Send Feedback: the user's words, whether diagnostics
// go with them, and how it went.
func (a *Page) Modals(c *ui.Context) {
	if !a.feedbackOpen {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	done := false
	kit.ThemedDialog(c, &a.feedbackOpen, func(panel ui.Element) {
		panel.Label(locales.ReportFeedback())
		// The check-up and its JSON scroll inside; the buttons stay at the
		// bottom of a dialog no taller than the window.
		ui.Column(c).Width(440).Gap(10).MinHeight(0).Shrink(1).Children(func() {
			if a.feedbackSent {
				ui.Text(c, locales.ReportThanks()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
				ui.Text(c, locales.ReportContact()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
				ui.Row(c).Gap(8).Justify(ui.End).Padding(12, 0, 0, 0).Children(func() {
					if kit.OutlineButton(c, locales.ReportAnother()).Clicked() {
						a.feedbackSent = false
						if a.feedbackDiag {
							a.runFeedbackDoctor()
						}
					}
					done = kit.PrimaryButton(c, locales.ReportOk()).AutoFocus().Clicked()
				})
				return
			}
			ui.Text(c, locales.ReportQuestion()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			field := kit.FieldArea(c, &a.feedbackDraft, locales.ReportHint(), 5, 12).FillWidth().Label(locales.ReportFeedbackLabel())
			if !a.feedbackBusy {
				field.AutoFocus()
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
			a.feedbackDoctorView(c)
			ui.Text(c, locales.ReportAnonymous()).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			if a.feedbackErr != "" {
				kit.ErrorRow(c, a.host.DisplayText(a.feedbackErr))
			}
			ui.Row(c).Gap(8).Justify(ui.End).AlignItems(ui.Center).Padding(8, 0, 0, 0).Children(func() {
				if a.feedbackBusy {
					ui.Text(c, locales.ReportSending()).FontSize(kit.FontBody).TextColor(p.Ink2)
				}
				done = kit.OutlineButton(c, locales.ReportCancel()).Clicked()
				send := kit.PrimaryButton(c, locales.ReportSend()).Disabled(a.feedbackBusy || a.feedbackDoctorBusy || strings.TrimSpace(a.feedbackDraft) == "")
				if send.Clicked() {
					if a.feedbackDiag && a.feedbackDoctorJSON == "" {
						// The friend sends nothing before seeing the check-up: make it first.
						a.runFeedbackDoctor()
					} else {
						a.SendFeedback()
					}
				}
			})
		})
	})
	if done {
		a.feedbackOpen = false
	}
	if !a.feedbackOpen {
		a.feedbackSent = false
	}
}

// sendFeedback sends what the dialog holds, as written, off the UI thread;
// the words stay until they went. Words the relay would not take are not
// cut: the dialog says so.
func (a *Page) SendFeedback() {
	message, diagnostics := a.feedbackDraft, a.feedbackDiag
	if strings.TrimSpace(message) == "" || a.feedbackBusy {
		return
	}
	doctor := ""
	if diagnostics {
		doctor = a.feedbackDoctorJSON
	}
	if len(message) > a.host.FeedbackLimit() {
		a.feedbackErr = a.host.FeedbackTooLong()
		return
	}
	a.feedbackBusy, a.feedbackErr = true, ""
	a.host.SendFeedback(message, diagnostics, doctor, func(err string) {
		a.feedbackBusy = false
		if err != "" {
			a.feedbackErr = err
			return
		}
		a.feedbackErr, a.feedbackSent, a.feedbackSentAt = "", true, a.host.Now()
		a.feedbackDoctorRan, a.feedbackDoctorErr = false, ""
		a.feedbackDoctorJSON, a.feedbackDoctorChecks = "", nil
		if a.feedbackDraft == message {
			a.feedbackDraft = ""
		}
	})
}
func (a *Page) runFeedbackDoctor() {
	if !a.host.FeedbackEnabled() || a.feedbackDoctorBusy {
		return
	}
	a.feedbackDoctorBusy, a.feedbackDoctorErr = true, ""
	a.host.ReadDiagnostics(func(text string, checks []heyaapi.DoctorCheck, err string) {
		a.feedbackDoctorBusy = false
		a.feedbackDoctorRan = err == ""
		a.feedbackDoctorJSON, a.feedbackDoctorChecks, a.feedbackDoctorErr = text, checks, err
	})
}

// feedbackDoctorView is the check-up over the feedback box: the friend sees
// what heya found and the exact diagnostics.json going with the words.
func (a *Page) feedbackDoctorView(c *ui.Context) {
	if !a.feedbackDiag {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	// It gives way to the header and buttons when the window is short; the
	// list and the JSON preview scroll inside it.
	ui.Column(c).Gap(6).FillWidth().MinHeight(0).Shrink(1).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.DoctorFeedbackTitle()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).Grow(1)
			if a.feedbackDoctorBusy {
				ui.Text(c, locales.DoctorRunning()).FontSize(kit.FontCaption).TextColor(p.Ink2)
			}
			if a.feedbackDoctorErr != "" {
				if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
					a.runFeedbackDoctor()
				}
			}
		})
		if a.feedbackDoctorErr != "" {
			kit.ErrorRow(c, a.host.DisplayText(a.feedbackDoctorErr))
		}
		if a.feedbackDoctorRan {
			ui.Scroll(c).MaxHeight(190).FillWidth().Shrink(1).MinHeight(0).Background(p.Card2).Radius(kit.RadiusBox).Border(1, p.Line).Children(func() {
				a.doctorChecksView(c, a.feedbackDoctorChecks)
			})
			ui.Text(c, locales.DoctorFeedbackSending()).FontSize(kit.FontCaption).TextColor(p.Ink3)
			ui.Scroll(c).MaxHeight(120).FillWidth().Shrink(1).MinHeight(0).Background(p.Card2).Radius(kit.RadiusBox).Border(1, p.Line).Padding(8).Children(func() {
				ui.Text(c, a.feedbackDoctorJSON).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.35).Pretty()
			})
		}
	})
}

// markWidth is the column ✓ ! × – stand in, one width for all, so the names
// after them start at one edge ( 细节普查).
const markWidth = 14
