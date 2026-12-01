package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"slices"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
)

// ReviewAPI is the part of API the To-do, Search and Projects pages ask.
type ReviewAPI interface {
	Todos(ctx context.Context) (heyaapi.TodoList, error)
	CloseTodo(ctx context.Context, id int64, note string) (heyaapi.Todo, error)
	ReviewInfo(ctx context.Context) (heyaapi.ReviewInfo, error)
	SearchReview(ctx context.Context, query string, days int) (heyaapi.ReviewSearch, error)
	Projects(ctx context.Context, query string) ([]heyaapi.Project, error)
	SaveProject(ctx context.Context, project heyaapi.Project) (heyaapi.Project, error)
	DeleteProject(ctx context.Context, path string) error
	DescribeProject(ctx context.Context, path, name string, again bool) (int64, error)
}

// ReviewView is the review page (docs/design.md「Mac App 的复盘页」): the open
// items, the last work-record search and the project cards. Hidden is set by
// the first 403 local-only: this App reaches heya through the tunnel, and the
// page is not asked again until the next pairing.
type ReviewView struct {
	Hidden bool
	// Ready is a to-do list read at least once; the page shows only then.
	Ready    bool
	Todos    []heyaapi.Todo
	TodosErr string
	// Pages is what the to-do list said of the optional pages (HasPage).
	Pages []string
	// Info is empty until heya has said which Macs and when after the first read.
	Info      heyaapi.ReviewInfo
	Search    heyaapi.ReviewSearch
	Searched  string
	Searching bool
	SearchErr string
	Projects  []heyaapi.Project
	// ProjectsQuery is what Projects was read for ("" is all of them).
	ProjectsQuery string
	ProjectsReady bool
	ProjectsErr   string
	// Research is the research-use reports (docs/design.md「Heya 的 Research 页」).
	Research      []heyaapi.ResearchReport
	ResearchReady bool
	ResearchErr   string
	// GitHub is heya's daily GitHub picks, newest first (docs/design.md「Heya 的 GitHub 页」).
	GitHub      []heyaapi.GitHubDay
	GitHubReady bool
	GitHubErr   string
	// Toolkit is the daily check of the tool family on each Mac.
	Toolkit      heyaapi.Toolkit
	ToolkitReady bool
	ToolkitErr   string
	// Outputs is the files tasks made, newest first.
	Outputs      []heyaapi.Output
	OutputsReady bool
	OutputsErr   string
}

// HasPage says whether heya has one of the Review pages beside the core's own
//: a heya Heya set up for a friend has none of them.
func (r ReviewView) HasPage(page string) bool {
	return slices.Contains(r.Pages, page)
}

// OpenTodos is the number of items not closed yet.
func (r ReviewView) OpenTodos() int {
	n := 0
	for _, item := range r.Todos {
		if item.ClosedAt == 0 {
			n++
		}
	}
	return n
}

type reviewState struct {
	ReviewView
	searchSeq   uint64
	projectsSeq uint64
	researchSeq uint64
	githubSeq   uint64
	toolkitSeq  uint64
	outputsSeq  uint64
}

// reviewFailed reports whether err hides the page; it hides it if so.
func (s *State) reviewFailed(err error) bool {
	if !heyaapi.IsLocalOnly(err) {
		return false
	}
	s.mu.Lock()
	s.review = reviewState{ReviewView: ReviewView{Hidden: true}}
	s.mu.Unlock()
	s.changed()
	return true
}

// reviewAPI is the API while the page may be asked, nil once it is hidden.
func (s *State) reviewAPI() API {
	s.mu.Lock()
	hidden := s.review.Hidden
	s.mu.Unlock()
	if hidden {
		return nil
	}
	return s.currentAPI()
}

// readLatest reads one of the review pages' lists with read; only the latest
// read lands. seq is that list's counter. land keeps what was read, or the
// error, and runs under s.mu.
func readLatest[T any](s *State, ctx context.Context, seq *uint64, read func(API) (T, error), land func(T, error)) {
	api := s.reviewAPI()
	if api == nil {
		return
	}
	s.mu.Lock()
	*seq++
	mine := *seq
	s.mu.Unlock()
	got, err := read(api)
	if ctx.Err() != nil || s.reviewFailed(err) {
		return
	}
	s.mu.Lock()
	if mine != *seq {
		s.mu.Unlock()
		return
	}
	land(got, err)
	s.mu.Unlock()
	s.changed()
}

// readList is readLatest for a page that keeps a copy of the list, whether
// it is ready and why it was not read (kept as keepError's kind).
func readList[E any](s *State, ctx context.Context, seq *uint64, read func(API) ([]E, error), list *[]E, ready *bool, why *string, kind string) {
	readLatest(s, ctx, seq, read, func(got []E, err error) {
		if err != nil {
			*why = keepError(kind, err)
			return
		}
		*list, *ready, *why = append([]E{}, got...), true, ""
	})
}

// RefreshTodos reads GET /api/todos: on connecting, after a tasks frame,
// when the window shows again and when the page opens.
func (s *State) RefreshTodos(ctx context.Context) { _ = s.readTodos(ctx) }

// readTodos is RefreshTodos, with why the items were not read.
func (s *State) readTodos(ctx context.Context) error {
	api := s.reviewAPI()
	if api == nil {
		return nil
	}
	list, err := api.Todos(ctx)
	if ctx.Err() != nil || s.reviewFailed(err) {
		return nil
	}
	s.mu.Lock()
	before := s.review
	if err != nil {
		s.review.TodosErr = keepError("describe", err)
	} else {
		s.review.Todos, s.review.Ready, s.review.TodosErr = append([]heyaapi.Todo{}, list.Items...), true, ""
		// Clone keeps an empty list apart from none said.
		s.review.Pages = slices.Clone(list.Pages)
	}
	// Every tasks frame asks again (stream.go); the same list again draws
	// nothing.
	same := before.Ready == s.review.Ready && before.TodosErr == s.review.TodosErr && slices.Equal(before.Todos, s.review.Todos) &&
		(before.Pages == nil) == (s.review.Pages == nil) && slices.Equal(before.Pages, s.review.Pages)
	s.mu.Unlock()
	if !same {
		s.changed()
	}
	return err
}

// CloseTodo marks one item done with the owner's note; the error is why not.
func (s *State) CloseTodo(ctx context.Context, id int64, note string) string {
	api := s.reviewAPI()
	if api == nil {
		return locales.ResearchNotConnected()
	}
	item, err := api.CloseTodo(ctx, id, strings.TrimSpace(note))
	if s.reviewFailed(err) {
		return ""
	}
	if err != nil {
		if code(err) == "closed" {
			s.RefreshTodos(ctx)
			return locales.ReviewAlreadyClosed()
		}
		return describeReview(err)
	}
	s.mu.Lock()
	next := append([]heyaapi.Todo{}, s.review.Todos...)
	for i := range next {
		if next[i].ID == id {
			next[i] = item
		}
	}
	s.review.Todos = next
	s.mu.Unlock()
	s.changed()
	return ""
}

// RefreshReviewInfo reads GET /api/review when the Search page opens. A
// failure keeps what was read before.
func (s *State) RefreshReviewInfo(ctx context.Context) {
	api := s.reviewAPI()
	if api == nil {
		return
	}
	info, err := api.ReviewInfo(ctx)
	if ctx.Err() != nil || s.reviewFailed(err) || err != nil {
		return
	}
	s.mu.Lock()
	s.review.Info = info
	s.mu.Unlock()
	s.changed()
}

// ReviewSearcher takes its place among the searches now, on the caller's
// thread, and gives the search to run later: a search asked earlier but run
// later still does not land over this one (, ⌘K asks from a
// goroutine each pause in the typing).
func (s *State) ReviewSearcher(query string) func(ctx context.Context, days int) {
	api := s.reviewAPI()
	query = strings.TrimSpace(query)
	if api == nil || query == "" {
		return func(context.Context, int) {}
	}
	s.mu.Lock()
	s.review.searchSeq++
	seq := s.review.searchSeq
	s.review.Searching, s.review.SearchErr = true, ""
	s.mu.Unlock()
	s.changed()
	return func(ctx context.Context, days int) { s.searchReview(ctx, api, seq, query, days) }
}

func (s *State) searchReview(ctx context.Context, api API, seq uint64, query string, days int) {
	result, err := api.SearchReview(ctx, query, days)
	if s.reviewFailed(err) {
		return
	}
	s.mu.Lock()
	if seq != s.review.searchSeq {
		s.mu.Unlock()
		return
	}
	s.review.Searching = false
	if err != nil {
		s.review.SearchErr = keepError("describeReview", err)
	} else {
		s.review.Search, s.review.Searched = result, query
	}
	s.mu.Unlock()
	s.changed()
}

// RefreshProjects reads the project cards, all or those matching query.
func (s *State) RefreshProjects(ctx context.Context, query string) {
	query = strings.TrimSpace(query)
	readLatest(s, ctx, &s.review.projectsSeq, func(api API) ([]heyaapi.Project, error) { return api.Projects(ctx, query) }, func(list []heyaapi.Project, err error) {
		if err != nil {
			s.review.ProjectsErr = keepError("describeReview", err)
			return
		}
		s.review.Projects, s.review.ProjectsQuery, s.review.ProjectsReady, s.review.ProjectsErr = append([]heyaapi.Project{}, list...), query, true, ""
	})
}

// SaveProject writes a card whole. A changed path is a move: the card at
// the new path is written first, then the old one is removed. It returns
// the saved card and why it failed, if it did.
func (s *State) SaveProject(ctx context.Context, project heyaapi.Project, oldPath string) (heyaapi.Project, string) {
	api := s.reviewAPI()
	if api == nil {
		return heyaapi.Project{}, locales.ResearchNotConnected()
	}
	saved, err := api.SaveProject(ctx, project)
	if s.reviewFailed(err) {
		return heyaapi.Project{}, ""
	}
	if err != nil {
		return heyaapi.Project{}, describeReview(err)
	}
	failure := ""
	if oldPath != "" && oldPath != saved.Path {
		if err := api.DeleteProject(ctx, oldPath); err != nil && code(err) != "not-found" && !s.reviewFailed(err) {
			failure = locales.ReviewMoveFailed(describeReview(err))
		}
	}
	s.mu.Lock()
	query := s.review.ProjectsQuery
	s.mu.Unlock()
	s.RefreshProjects(ctx, query)
	return saved, failure
}

// DescribeProject has a task read the folder and write its card (again:
// rewrite the card at path); the card shows up once the task is done. It
// returns the task's ID and why it failed, if it did.
func (s *State) DescribeProject(ctx context.Context, path, name string, again bool) (int64, string) {
	api := s.reviewAPI()
	if api == nil {
		return 0, locales.ResearchNotConnected()
	}
	id, err := api.DescribeProject(ctx, path, name, again)
	if s.reviewFailed(err) {
		return 0, ""
	}
	if err != nil {
		switch code(err) {
		case "cwd":
			if again {
				return 0, locales.ReviewFolderRemote()
			}
			return 0, locales.ReviewFolderInvalid()
		case "not-found":
			return 0, locales.ReviewProjectGone()
		case "cwd-private":
			return 0, locales.ReviewFolderPrivate()
		case "exists":
			return 0, locales.ReviewProjectExists()
		}
		return 0, describeReview(err)
	}
	s.RefreshTasks(ctx)
	return id, ""
}

// DeleteProject removes the card at path; one already gone counts as removed.
func (s *State) DeleteProject(ctx context.Context, path string) string {
	api := s.reviewAPI()
	if api == nil {
		return locales.ResearchNotConnected()
	}
	err := api.DeleteProject(ctx, path)
	if s.reviewFailed(err) {
		return ""
	}
	if err != nil && code(err) != "not-found" {
		return describeReview(err)
	}
	s.mu.Lock()
	next := []heyaapi.Project{}
	for _, project := range s.review.Projects {
		if project.Path != path {
			next = append(next, project)
		}
	}
	s.review.Projects = next
	s.mu.Unlock()
	s.changed()
	return ""
}

func code(err error) string {
	var failure *heyaapi.Error
	if errors.As(err, &failure) {
		return failure.Code
	}
	return ""
}

func describeReview(err error) string {
	switch code(err) {
	case "invalid":
		return locales.ReviewContentInvalid()
	case "no-records":
		return locales.ReviewNoRecords()
	}
	return describe(err)
}
