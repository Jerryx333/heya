package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// TestHighlightsContract: GET /api/highlights decodes as docs/app-api.md
// 「要事页」 says, the cards as GET /api/pending's items; an event's category
// comes along.
func TestHighlightsContract(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/highlights" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		io.WriteString(w, `{"pending":{"live":[{"key":"claude-auth","level":"error","title":"Claude 掉登录了","fix":"跑 claude login","since":5}],`+
			`"alerts":[{"eventId":812,"createdAt":10,"line":"heya 卡在一个界面弹窗上，消息先排着。","text":"全文"}],`+
			`"cards":[{"target":"approval","id":"ap-1","outlet":"app","createdAt":11,"expiresAt":99,"eventId":813,"approval":{"summary":"执行：ls"},"answered":false}]},`+
			`"digests":[{"eventId":900,"createdAt":12,"title":"安全漏洞速报","line":"安全速报 2026-11-05","text":"**安全速报**"},{"eventId":901,"createdAt":13,"line":"无名","text":"x"},`+
			`{"createdAt":14,"title":"每日邮箱报告","line":"3 封要回","text":"**3 封**","task":383,"ref":"report:task-report:ab"}],`+
			`"records":[{"eventId":880,"createdAt":9,"title":"推特关注取关","line":"本轮确认关注 4 人","text":"…"}]}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	got, err := client.Highlights(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := Highlights{
		Pending: HighlightsPending{
			Live:   []Alert{{Key: "claude-auth", Level: "error", Title: "Claude 掉登录了", Fix: "跑 claude login", Since: 5}},
			Alerts: []HighlightItem{{EventID: 812, CreatedAt: 10, Line: "heya 卡在一个界面弹窗上，消息先排着。", Text: "全文"}},
			Cards:  []PendingItem{{Target: "approval", ID: "ap-1", Outlet: "app", CreatedAt: 11, ExpiresAt: 99, EventID: 813, Approval: &Approval{Summary: "执行：ls"}}},
		},
		Digests: []HighlightItem{{EventID: 900, CreatedAt: 12, Title: "安全漏洞速报", Line: "安全速报 2026-11-05", Text: "**安全速报**"}, {EventID: 901, CreatedAt: 13, Line: "无名", Text: "x"},
			{CreatedAt: 14, Title: "每日邮箱报告", Line: "3 封要回", Text: "**3 封**", Task: 383, Ref: "report:task-report:ab"}},
		Records: []HighlightItem{{EventID: 880, CreatedAt: 9, Title: "推特关注取关", Line: "本轮确认关注 4 人", Text: "…"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	var event Event
	if err := json.Unmarshal([]byte(`{"id":1,"kind":"out","text":"x","createdAt":1,"category":"digest"}`), &event); err != nil || event.Category != "digest" {
		t.Fatal(event, err)
	}
}

// TestHighlightsOldHeya: a heya without the route answers 404, which the App
// tells apart.
func TestHighlightsOldHeya(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(404)
		io.WriteString(w, `{"error":"not-found"}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	_, err = newSignedClient(t, server, NewSigner(key)).Highlights(context.Background())
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 404 {
		t.Fatalf("%v", err)
	}
}

// TestDismissHighlightContract: POST /api/highlights/dismiss {eventId} or
// {ref}, 204.
func TestDismissHighlightContract(t *testing.T) {
	var got []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/highlights/dismiss" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body) != 1 {
			t.Errorf("invalid body %+v, %v", body, err)
		}
		got = append(got, fmt.Sprint(body))
		w.WriteHeader(204)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	if err := client.DismissHighlight(context.Background(), HighlightItem{EventID: 812}); err != nil {
		t.Fatal(err)
	}
	if err := client.DismissHighlight(context.Background(), HighlightItem{Task: 404, Ref: "report:task-report:404:3"}); err != nil {
		t.Fatal(err)
	}
	if err := client.DismissHighlight(context.Background(), HighlightItem{}); err == nil {
		t.Fatal("invalid ID accepted")
	}
	if !reflect.DeepEqual(got, []string{"map[eventId:812]", "map[ref:report:task-report:404:3]"}) {
		t.Fatalf("got %v", got)
	}
}
