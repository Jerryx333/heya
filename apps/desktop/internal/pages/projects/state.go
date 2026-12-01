package projects

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

type Host interface {
	Context() context.Context                                                     // UI thread.
	Run(work func())                                                              // UI thread, runs work in the background.
	Update(apply func())                                                          // Background thread, calls apply on UI.
	RefreshProjects(context.Context, string)                                      // Background thread.
	DescribeProject(context.Context, string, string, bool) (int64, string)        // Background thread.
	SaveProject(context.Context, heyaapi.Project, string) (heyaapi.Project, string) // Background thread.
	DeleteProject(context.Context, string) string                                 // Background thread.
	ChooseFolder(title, button string) string                                     // Background thread, waits for the dialog on UI.
	ConfirmDelete(title, message, detail, yes string) bool                        // Background thread, waits for the dialog on UI.
	Relative(int64) string                                                        // UI thread.
	Spinner(*ui.Context)                                                          // UI thread.
	Title(*ui.Context, string, string)                                            // UI thread.
	TabNote(*ui.Context, string)                                                  // UI thread.
	Field(*ui.Context, string, func())                                            // UI thread, calls the field on UI.
	Problem(*ui.Context, string, bool)                                            // UI thread.
}
type Page struct {
	host         Host
	projectQuery string
	projectOpen  string
	projectDraft heyaapi.Project
	projectErr   string
	projectBusy  bool
	// Add project: the task reading the chosen folder until it reports.
	projectTask int64
}

func New(host Host) *Page { return &Page{host: host} }
func (p *Page) Enter() {
	p.projectOpen = ""
	ctx := p.host.Context()
	query := p.projectQuery
	p.host.Run(func() { p.host.RefreshProjects(ctx, query) })
}

// Left retains the search and pending task while another page is open.
func (p *Page) Left() {}

func (p *Page) Query() string          { return p.projectQuery }
func (p *Page) Draft() *heyaapi.Project { return &p.projectDraft }
func (p *Page) OpenPath() string       { return p.projectOpen }
func (p *Page) PendingTask() int64     { return p.projectTask }
func (p *Page) ErrorText() string      { return p.projectErr }
func (p *Page) Busy() bool             { return p.projectBusy }
