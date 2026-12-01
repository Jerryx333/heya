package heyaapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"reflect"
	"testing"
)

func TestReviewCalls(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var calls, bodies []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		bodies = append(bodies, string(body))
		switch r.Method + " " + r.URL.Path {
		case "GET /api/todos":
			io.WriteString(w, `{"items":[{"id":1,"title":"a","detail":"d","origin":null,"createdAt":1,"updatedAt":1,"closedAt":null,"closeNote":null},`+
				`{"id":2,"title":"b","detail":"e","origin":"mac-a 工作记录 2026-10-24","createdAt":1,"updatedAt":2,"closedAt":2,"closeNote":"done"}],"pages":["github"]}`)
		case "POST /api/todos/1/close":
			io.WriteString(w, `{"item":{"id":1,"title":"a","detail":"d","origin":null,"createdAt":1,"updatedAt":3,"closedAt":3,"closeNote":"老板在 App 里标记做完"}}`)
		case "GET /api/review":
			io.WriteString(w, `{"machines":["mac-a","mac-b"],"at":"04:30"}`)
		case "GET /api/review/search":
			io.WriteString(w, `{"hits":[{"source":"mac-a","date":"2026-10-29","header":"Claude Code · ~/code/heya","line":12,"snippet":"采集"}],"total":7}`)
		case "GET /api/projects":
			io.WriteString(w, `{"projects":[{"path":"~/code/heya","name":"heya","summary":"s","resources":"","createdAt":1,"updatedAt":2}]}`)
		case "PUT /api/projects":
			io.WriteString(w, `{"project":{"path":"~/code/heya","name":"heya","summary":"new","resources":"r","createdAt":1,"updatedAt":3}}`)
		case "DELETE /api/projects":
			io.WriteString(w, `{"ok":true}`)
		case "POST /api/projects/describe":
			io.WriteString(w, `{"id":12}`)
		default:
			t.Errorf("path %s", r.URL.RequestURI())
		}
	})
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP = &http.Client{Transport: sessionTransport{handler}}
	ctx := context.Background()
	todos, err := c.Todos(ctx)
	if err != nil || len(todos.Items) != 2 || todos.Items[0].Origin != "" || todos.Items[0].ClosedAt != 0 || todos.Items[1].CloseNote != "done" ||
		len(todos.Pages) != 1 || todos.Pages[0] != "github" {
		t.Fatal(todos, err)
	}
	closed, err := c.CloseTodo(ctx, 1, "老板在 App 里标记做完")
	if err != nil || closed.ClosedAt != 3 {
		t.Fatal(closed, err)
	}
	found, err := c.SearchReview(ctx, "采集 程序", 30)
	if err != nil || found.Total != 7 || len(found.Hits) != 1 || found.Hits[0].Line != 12 {
		t.Fatal(found, err)
	}
	if _, err := c.SearchReview(ctx, "x", 0); err != nil {
		t.Fatal(err)
	}
	projects, err := c.Projects(ctx, "")
	if err != nil || len(projects) != 1 || projects[0].Path != "~/code/heya" {
		t.Fatal(projects, err)
	}
	if _, err := c.Projects(ctx, "视频"); err != nil {
		t.Fatal(err)
	}
	saved, err := c.SaveProject(ctx, Project{Path: "~/code/heya", Name: "heya", Summary: "new", Resources: "r", CreatedAt: 99})
	if err != nil || saved.Summary != "new" {
		t.Fatal(saved, err)
	}
	if err := c.DeleteProject(ctx, "~/code/heya"); err != nil {
		t.Fatal(err)
	}
	if id, err := c.DescribeProject(ctx, " ~/code/new ", "", false); err != nil || id != 12 {
		t.Fatal(id, err)
	}
	if _, err := c.DescribeProject(ctx, "/srv/x", "新项目", true); err != nil {
		t.Fatal(err)
	}
	info, err := c.ReviewInfo(ctx)
	if err != nil || !reflect.DeepEqual(info, ReviewInfo{Machines: []string{"mac-a", "mac-b"}, At: "04:30"}) {
		t.Fatal(info, err)
	}
	want := []string{"GET /api/todos", "POST /api/todos/1/close",
		"GET /api/review/search?q=%E9%87%87%E9%9B%86+%E7%A8%8B%E5%BA%8F&days=30", "GET /api/review/search?q=x",
		"GET /api/projects", "GET /api/projects?q=%E8%A7%86%E9%A2%91", "PUT /api/projects", "DELETE /api/projects?path=~%2Fcode%2Fheya",
		"POST /api/projects/describe", "POST /api/projects/describe", "GET /api/review"}
	if !reflect.DeepEqual(calls, want) {
		t.Fatal(calls)
	}
	if bodies[1] != `{"note":"老板在 App 里标记做完"}` || bodies[6] != `{"path":"~/code/heya","name":"heya","summary":"new","resources":"r"}` ||
		bodies[8] != `{"path":"~/code/new"}` || bodies[9] != `{"path":"/srv/x","name":"新项目","again":true}` {
		t.Fatal(bodies)
	}
	for _, err := range []error{
		func() error { _, err := c.CloseTodo(ctx, 0, "x"); return err }(),
		func() error { _, err := c.CloseTodo(ctx, 1, "  "); return err }(),
		func() error { _, err := c.SearchReview(ctx, " ", 7); return err }(),
		func() error { _, err := c.SearchReview(ctx, "x", 3651); return err }(),
		c.DeleteProject(ctx, ""),
		func() error { _, err := c.DescribeProject(ctx, "  ", "x", false); return err }(),
	} {
		if !errors.Is(err, ErrBadRequest) {
			t.Fatal(err)
		}
	}
	if len(calls) != len(want) {
		t.Fatal("a refused call reached the server")
	}
}

func TestReviewLocalOnly(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	code := "local-only"
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"error":"`+code+`"}`)
	})}}
	_, err = c.Todos(context.Background())
	if !IsLocalOnly(err) {
		t.Fatal(err)
	}
	code = "revoked"
	_, err = c.Todos(context.Background())
	if err == nil || IsLocalOnly(err) {
		t.Fatal(err)
	}
}
