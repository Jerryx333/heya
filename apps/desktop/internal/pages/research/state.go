package research

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"strings"
)

type Host interface {
	Context() context.Context                                                                    // UI thread, provides the context for background work.
	Run(work func())                                                                             // UI thread, runs work in the background.
	Update(apply func())                                                                         // Background thread, applies on the UI thread.
	RefreshResearch(context.Context)                                                             // Background thread.
	StartResearch(context.Context, string) (int64, string)                                       // Background thread.
	ResearchReport(context.Context, string) (heyaapi.ResearchReport, string)                      // Background thread.
	SaveResearch(context.Context, string, string, string, string) (heyaapi.ResearchSaved, string) // Background thread.
	DeleteResearch(context.Context, string) (heyaapi.ResearchTakedown, string)                    // Background thread.
	PublishResearch(context.Context, string) (heyaapi.ResearchPublished, string)                  // Background thread.
	UnpublishResearch(context.Context, string) (heyaapi.ResearchTakedown, string)                 // Background thread.
	Ask(title, message, detail, yes string) bool                                                 // Background thread, waits for an answer on UI.
	AskDanger(title, message, detail, yes string) bool                                           // Background thread, waits for an answer on UI.
	Reports() []heyaapi.ResearchReport                                                            // UI thread.
	Confirming() bool                                                                            // UI thread.
	DisplayText(string) string                                                                   // UI thread.
	DeferredText(string, map[string]any) string                                                  // UI or background thread.
	Title(*ui.Context, string, string)                                                           // UI thread.
	TabNote(*ui.Context, string)                                                                 // UI thread.
	Field(*ui.Context, string, func())                                                           // UI thread, draws the field on UI.
	Spinner(*ui.Context)                                                                         // UI thread.
	Skeleton(*ui.Context, kit.SkeletonShape, string) ui.Element                                  // UI thread.
	Markdown(*ui.Context, string, bool)                                                          // UI thread.
}

type Page struct {
	host Host
	// Research page: the find box; the report shown (its slug, "" for the
	// list) as read and as edited, and whether its fields are open; what a
	// save, delete or start is doing ("" when none runs) and what came of
	// it; the New research box; the task researching until it reports;
	// whether the body field opens anew at its first line (researchEditor).
	researchQuery    string
	researchOpen     string
	researchShown    heyaapi.ResearchReport
	researchDraft    heyaapi.ResearchReport
	researchEditing  bool
	researchLoading  bool
	researchBusy     string
	researchErr      string
	researchNote     string
	researchNew      bool
	researchQuestion string
	researchTask     int64
	researchFromTop  bool
}

func New(host Host) *Page { return &Page{host: host} }

// Enter returns to the list unless the editor still holds a draft.
func (p *Page) Enter(reentering bool) {
	if !p.researchEditing {
		p.closeResearch()
	}
	p.researchFromTop = p.researchEditing && reentering
	ctx := p.host.Context()
	p.host.Run(func() { p.host.RefreshResearch(ctx) })
}

// Left retains the draft and pending requests when another page opens.
func (p *Page) Left() {}

func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return line
}

func (p *Page) Draft() *heyaapi.ResearchReport { return &p.researchDraft }
func (p *Page) Shown() heyaapi.ResearchReport  { return p.researchShown }
func (p *Page) Editing() bool                 { return p.researchEditing }
func (p *Page) OpenSlug() string              { return p.researchOpen }
func (p *Page) PendingTask() int64            { return p.researchTask }
func (p *Page) Starting() bool                { return p.researchNew }
func (p *Page) SetQuery(text string)          { p.researchQuery = text }
func (p *Page) SetQuestion(text string)       { p.researchQuestion = text }
func (p *Page) QuestionText() string          { return p.researchQuestion }
func (p *Page) SetBusy(text string)           { p.researchBusy = text }
func (p *Page) BusyText() string              { return p.researchBusy }
func (p *Page) ErrorText() string             { return p.researchErr }
func (p *Page) SetNote(text string)           { p.researchNote = text }
