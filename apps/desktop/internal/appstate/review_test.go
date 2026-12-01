package appstate

import (
	"context"
	"fmt"
	"reflect"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// fakeReview is the review routes of fakeAPI: what they answer and what was asked.
type fakeReview struct {
	todos     []heyaapi.Todo
	todosErr  error
	todoGets  int
	closeErr  error
	closes    []string
	info      heyaapi.ReviewInfo
	infoErr   error
	search    heyaapi.ReviewSearch
	searchErr error
	searches  []string
	projects  []heyaapi.Project
	listed    []string
	saveErr   error
	saved     []heyaapi.Project
	deleteErr error
	deleted   []string
	// DescribeProject calls as path:name.
	described   []string
	describeErr error
}

func (f *fakeAPI) Todos(context.Context) (heyaapi.TodoList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.todoGets++
	return heyaapi.TodoList{Items: f.review.todos}, f.review.todosErr
}
func (f *fakeAPI) CloseTodo(_ context.Context, id int64, note string) (heyaapi.Todo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.closes = append(f.review.closes, fmt.Sprintf("%d:%s", id, note))
	if f.review.closeErr != nil {
		return heyaapi.Todo{}, f.review.closeErr
	}
	for _, item := range f.review.todos {
		if item.ID == id {
			item.ClosedAt, item.CloseNote = 99, note
			return item, nil
		}
	}
	return heyaapi.Todo{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *fakeAPI) ReviewInfo(context.Context) (heyaapi.ReviewInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.review.info, f.review.infoErr
}
func (f *fakeAPI) SearchReview(_ context.Context, query string, days int) (heyaapi.ReviewSearch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.searches = append(f.review.searches, fmt.Sprintf("%s:%d", query, days))
	return f.review.search, f.review.searchErr
}
func (f *fakeAPI) Projects(_ context.Context, query string) ([]heyaapi.Project, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.listed = append(f.review.listed, query)
	return f.review.projects, nil
}
func (f *fakeAPI) SaveProject(_ context.Context, project heyaapi.Project) (heyaapi.Project, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.saved = append(f.review.saved, project)
	return project, f.review.saveErr
}
func (f *fakeAPI) DescribeProject(_ context.Context, path, name string, again bool) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.described = append(f.review.described, fmt.Sprintf("%s:%s:%v", path, name, again))
	if f.review.describeErr != nil {
		return 0, f.review.describeErr
	}
	return 42, nil
}
func (f *fakeAPI) DeleteProject(_ context.Context, path string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.deleted = append(f.review.deleted, path)
	return f.review.deleteErr
}

var localOnly = &heyaapi.Error{Status: 403, Code: "local-only"}

func TestReviewHiddenOnLocalOnlyAndNotAskedAgain(t *testing.T) {
	api := &fakeAPI{review: fakeReview{todosErr: localOnly}}
	s := New(Deps{Store: heyaapi.NewMemoryStore()})
	s.api = api
	ctx := context.Background()
	s.RefreshTodos(ctx)
	if view := s.Snapshot().Review; !view.Hidden || view.Ready {
		t.Fatal(view)
	}
	s.RefreshTodos(ctx)
	s.ReviewSearcher("x")(ctx, 7)
	s.RefreshProjects(ctx, "")
	if api.review.todoGets != 1 || len(api.review.searches) != 0 || len(api.review.listed) != 0 {
		t.Fatal("asked again after local-only", api.review)
	}
	// A new pairing (here: Unpair) asks again.
	_ = s.Unpair()
	if s.Snapshot().Review.Hidden {
		t.Fatal("still hidden after unpairing")
	}
}

func TestReviewOtherErrorsKeepThePage(t *testing.T) {
	api := &fakeAPI{review: fakeReview{todos: []heyaapi.Todo{{ID: 1, Title: "a"}, {ID: 2, Title: "b", ClosedAt: 5}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshTodos(ctx)
	view := s.Snapshot().Review
	if !view.Ready || view.Hidden || view.OpenTodos() != 1 {
		t.Fatal(view)
	}
	api.review.todosErr = &heyaapi.Error{Status: 503, Code: "busy"}
	s.RefreshTodos(ctx)
	view = s.Snapshot().Review
	if !view.Ready || view.Hidden || len(view.Todos) != 2 || view.TodosErr == "" {
		t.Fatal(view)
	}
}

func TestReviewCloseTodo(t *testing.T) {
	api := &fakeAPI{review: fakeReview{todos: []heyaapi.Todo{{ID: 1, Title: "a"}, {ID: 2, Title: "b"}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshTodos(ctx)
	if failure := s.CloseTodo(ctx, 2, "  老板在 App 里标记做完  "); failure != "" {
		t.Fatal(failure)
	}
	view := s.Snapshot().Review
	if view.Todos[1].ClosedAt == 0 || view.Todos[1].CloseNote != "老板在 App 里标记做完" || view.OpenTodos() != 1 {
		t.Fatal(view.Todos)
	}
	api.review.closeErr = &heyaapi.Error{Status: 409, Code: "closed"}
	gets := api.review.todoGets
	if failure := s.CloseTodo(ctx, 1, "x"); failure != "已经关闭了" || api.review.todoGets != gets+1 {
		t.Fatal(failure, api.review.todoGets)
	}
	api.review.closeErr = &heyaapi.Error{Status: 400, Code: "invalid"}
	if failure := s.CloseTodo(ctx, 1, "x"); failure == "" {
		t.Fatal("no failure for invalid")
	}
	api.review.closeErr = localOnly
	if failure := s.CloseTodo(ctx, 1, "x"); failure != "" || !s.Snapshot().Review.Hidden {
		t.Fatal(failure)
	}
}

func TestReviewSearchAndProjects(t *testing.T) {
	api := &fakeAPI{review: fakeReview{search: heyaapi.ReviewSearch{Hits: []heyaapi.ReviewHit{{Source: "mac-a", Line: 3}}, Total: 4},
		projects: []heyaapi.Project{{Path: "~/a", Name: "a"}, {Path: "~/b", Name: "b"}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.ReviewSearcher("  ")(ctx, 30)
	s.ReviewSearcher(" 采集 ")(ctx, 30)
	view := s.Snapshot().Review
	if view.Searching || view.Searched != "采集" || view.Search.Total != 4 || !reflect.DeepEqual(api.review.searches, []string{"采集:30"}) {
		t.Fatal(view, api.review.searches)
	}
	api.review.searchErr = &heyaapi.Error{Status: 404, Code: "no-records"}
	s.ReviewSearcher("y")(ctx, 7)
	if view := s.Snapshot().Review; view.SearchErr != "还没有工作记录" || view.Searched != "采集" {
		t.Fatal(view)
	}
	s.RefreshProjects(ctx, " 视频 ")
	if view := s.Snapshot().Review; !view.ProjectsReady || view.ProjectsQuery != "视频" || len(view.Projects) != 2 {
		t.Fatal(view)
	}
	// Moving a card: the new path first, then the old one goes; the list is read again with the same query.
	saved, failure := s.SaveProject(ctx, heyaapi.Project{Path: "~/c", Name: "a", Summary: "s"}, "~/a")
	if failure != "" || saved.Path != "~/c" || !reflect.DeepEqual(api.review.deleted, []string{"~/a"}) || !reflect.DeepEqual(api.review.listed, []string{"视频", "视频"}) {
		t.Fatal(failure, api.review)
	}
	if _, failure := s.SaveProject(ctx, heyaapi.Project{Path: "~/b", Name: "b", Summary: "s"}, "~/b"); failure != "" || len(api.review.deleted) != 1 {
		t.Fatal(failure, api.review.deleted)
	}
	api.review.deleteErr = &heyaapi.Error{Status: 503, Code: "busy"}
	if _, failure := s.SaveProject(ctx, heyaapi.Project{Path: "~/d", Name: "b", Summary: "s"}, "~/b"); failure == "" {
		t.Fatal("old path left without a word")
	}
	api.review.deleteErr = &heyaapi.Error{Status: 404, Code: "not-found"}
	if failure := s.DeleteProject(ctx, "~/b"); failure != "" {
		t.Fatal(failure)
	}
	if view := s.Snapshot().Review; len(view.Projects) != 1 || view.Projects[0].Path != "~/a" {
		t.Fatal(view.Projects)
	}
	api.review.saveErr = &heyaapi.Error{Status: 400, Code: "invalid"}
	if _, failure := s.SaveProject(ctx, heyaapi.Project{Path: "~/e"}, ""); failure == "" {
		t.Fatal("invalid saved")
	}
}

func TestDescribeProject(t *testing.T) {
	api := &fakeAPI{}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	if id, failure := s.DescribeProject(ctx, "~/code/new", "新", false); id != 42 || failure != "" || !reflect.DeepEqual(api.review.described, []string{"~/code/new:新:false"}) {
		t.Fatal(id, failure, api.review.described)
	}
	for errCode, want := range map[string]string{"cwd": "这个目录不存在，或不是绝对路径 / ~/ 开头", "exists": "这个目录已经有档案了：打开它点 Describe again", "cwd-private": "这是 Heya 自己的私有目录，不能当项目"} {
		api.review.describeErr = &heyaapi.Error{Status: 400, Code: errCode}
		if id, failure := s.DescribeProject(ctx, "/x", "", false); id != 0 || failure != want {
			t.Fatal(errCode, id, failure)
		}
	}
	for errCode, want := range map[string]string{"cwd": "这台 Mac 上找不到这个目录（别的 Mac 上的项目重写不了）", "not-found": "这条档案已经不在了"} {
		api.review.describeErr = &heyaapi.Error{Status: 404, Code: errCode}
		if id, failure := s.DescribeProject(ctx, "mac-b:~/x", "", true); id != 0 || failure != want {
			t.Fatal(errCode, id, failure)
		}
	}
	api.review.describeErr = localOnly
	if id, failure := s.DescribeProject(ctx, "/x", "", false); id != 0 || failure != "" || !s.Snapshot().Review.Hidden {
		t.Fatal(id, failure)
	}
}

func TestReviewInfo(t *testing.T) {
	api := &fakeAPI{review: fakeReview{info: heyaapi.ReviewInfo{Machines: []string{"mac-a", "mac-b"}, At: "04:30"}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshReviewInfo(ctx)
	if info := s.Snapshot().Review.Info; !reflect.DeepEqual(info, api.review.info) {
		t.Fatal(info)
	}
	// An older heya has no such route: what was read stays.
	api.review.infoErr = &heyaapi.Error{Status: 404, Code: "not-found"}
	s.RefreshReviewInfo(ctx)
	if info := s.Snapshot().Review.Info; info.At != "04:30" {
		t.Fatal(info)
	}
	api.review.infoErr = localOnly
	s.RefreshReviewInfo(ctx)
	if view := s.Snapshot().Review; !view.Hidden || view.Info.At != "" {
		t.Fatal(view)
	}
}

func TestTasksFrameRefreshesTodos(t *testing.T) {
	api := &fakeAPI{}
	s := New(Deps{})
	s.api = api
	s.HandleFrame(context.Background(), "tasks", []byte(`{"tasks":[]}`))
	s.frames.work.Wait()
	if api.review.todoGets != 1 {
		t.Fatal(api.review.todoGets)
	}
}

// A search asked first but run last does not land over the one asked after
// it: the place is taken when asked (, ⌘K runs each in a goroutine).
func TestReviewSearcherKeepsTheAskingOrder(t *testing.T) {
	api := &fakeAPI{review: fakeReview{search: heyaapi.ReviewSearch{Total: 1}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	first := s.ReviewSearcher("旧")
	second := s.ReviewSearcher("新")
	if !s.Snapshot().Review.Searching {
		t.Fatal("not searching once asked")
	}
	second(ctx, 365)
	first(ctx, 365)
	if view := s.Snapshot().Review; view.Searched != "新" || view.Searching {
		t.Fatal(view.Searched, view.Searching)
	}
}

func TestTaskSafeguardedError(t *testing.T) {
	err := &heyaapi.Error{Status: 409, Code: "task-safeguarded"}
	if got := localized(keepError("describe", err)); got != locales.ActionTaskSafeguarded() {
		t.Fatalf("safeguarded: %q", got)
	}
	err.SafeguardCyber = true
	if got := localized(keepError("describe", err)); got != locales.ActionTaskSafeguardedCyber() {
		t.Fatalf("cyber safeguard: %q", got)
	}
}
