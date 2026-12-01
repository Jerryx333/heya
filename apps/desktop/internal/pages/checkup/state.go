package checkup

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"time"
)

type CrashChoice uint8

const (
	CrashAsk CrashChoice = iota
	CrashOn
	CrashOff
)

type Snapshot struct {
	At, Err, AnswerErr, Version                     string
	Busy, AnswerBusy, Ran, HasLogs, FeedbackEnabled bool
	Checks                                          []heyaapi.DoctorCheck
	CrashChoice                                     CrashChoice
}

type Host interface {
	OpenLogs()                                                  // UI.
	RunDoctor()                                                 // UI, starts the background check.
	Spinner(*ui.Context)                                        // UI.
	DoctorAction(*ui.Context, heyaapi.DoctorCheck)               // UI.
	Toolbox(*ui.Context)                                        // UI.
	ClockText(int64) string                                     // UI.
	DisplayText(string) string                                  // UI.
	CrashReportDetail() string                                  // UI.
	SetCrashChoice(CrashChoice)                                 // UI.
	FeedbackEnabled() bool                                      // UI.
	FeedbackLimit() int                                         // UI.
	FeedbackTooLong() string                                    // UI.
	Now() time.Time                                             // UI.
	ReadDiagnostics(func(string, []heyaapi.DoctorCheck, string)) // UI, reads in the background and calls back on UI.
	SendFeedback(string, bool, string, func(string))            // UI, sends in the background and calls back on UI.
}

type Page struct {
	host                 Host
	feedbackOpen         bool
	feedbackDraft        string
	feedbackDiag         bool
	feedbackBusy         bool
	feedbackErr          string
	feedbackSent         bool
	feedbackSentAt       time.Time
	feedbackPayload      bool
	feedbackFocus        bool
	feedbackDoctorBusy   bool
	feedbackDoctorErr    string
	feedbackDoctorRan    bool
	feedbackDoctorJSON   string
	feedbackDoctorChecks []heyaapi.DoctorCheck
}

func New(host Host) *Page { return &Page{host: host} }

func (p *Page) FocusFeedback() {
	p.feedbackOpen = false
	p.feedbackFocus, p.feedbackDiag = true, true
}

func (p *Page) PrepareFeedback() {
	if !p.feedbackDoctorRan && !p.feedbackDoctorBusy {
		p.runFeedbackDoctor()
	}
}

// Left keeps the draft, focus request and in-flight diagnostics for the next visit.
func (p *Page) Left() {}

// PreviewFeedback opens the standalone feedback dialog with example text.
func (p *Page) PreviewFeedback(draft string) { p.feedbackOpen, p.feedbackDraft = true, draft }

func (p *Page) FeedbackOpen() bool     { return p.feedbackOpen }
func (p *Page) FeedbackFocus() bool    { return p.feedbackFocus }
func (p *Page) DiagnosticsReady() bool { return p.feedbackDoctorRan }

func (p *Page) FeedbackDraft() string         { return p.feedbackDraft }
func (p *Page) SetFeedbackDraft(draft string) { p.feedbackDraft = draft }
func (p *Page) ResetFeedbackSent()            { p.feedbackSent = false }
func (p *Page) ClearDiagnostics() {
	p.feedbackDoctorRan, p.feedbackDoctorErr = false, ""
	p.feedbackDoctorJSON, p.feedbackDoctorChecks = "", nil
}

func (p *Page) IncludeDiagnostics() { p.feedbackDiag = true }
func (p *Page) ShowDiagnostics()    { p.feedbackPayload = true }
