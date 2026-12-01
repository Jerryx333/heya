package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"image/png"
	"os"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func ownerSessions() []heyaapi.OwnerSession {
	return []heyaapi.OwnerSession{
		{ID: "0123456789abcdef", Repo: "heya", Agent: "claude", Host: "mac-a", State: "waiting", Since: at(-1), Tool: "Bash", Summary: "review command", Title: "审查命令"},
		{ID: "1111111111111111", Repo: "other", Agent: "codex", Host: "mac-a", State: "done", Since: at(-2), Summary: "finished"},
		{ID: "2222222222222222", Repo: "work", Agent: "claude", Host: "mac-a", State: "working", Since: at(-3), Title: "热更新方案"},
	}
}
func TestSessionsNavigationAndDetails(t *testing.T) {
	sessions := ownerSessions()
	sessions[0].Tool = "AskUserQuestion"
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: sessions, Unreachable: []string{"mac-b"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	for _, label := range []string{"会话", "审查命令", "Claude 在等你 · heya", "AskUserQuestion · review command", "Codex #1111", "已完成 · 新消息", "回答问题", "干活中", "连不上 mac-b"} {
		mustLabel(t, tt, label)
	}
	if h.a.state.Snapshot().PendingCount != 1 {
		t.Fatal("waiting not counted")
	}
	tt.Key(0, ui.KeyEscape)
	for _, want := range []string{selHighlights, sessionSel("0123456789abcdef")} { // 今天 is 要事's part
		tt.Key(0, ui.KeyDown)
		if h.a.sel != want {
			t.Fatalf("方向键选择 %q，想要 %q", h.a.sel, want)
		}
	}
	isOpenTerminal := func(label string) bool {
		return label == "打开终端" || (strings.HasPrefix(label, "在 ") && strings.HasSuffix(label, " 中打开"))
	}
	for _, label := range tt.Texts() {
		if isOpenTerminal(label) || slices.Contains([]string{"关闭终端", "批准", "发送", "终端"}, label) {
			t.Fatalf("removed action is visible: %s", label)
		}
	}
	mustClick(t, tt, "Codex #1111")
	tt.Frame()
	for _, label := range tt.Texts() {
		if isOpenTerminal(label) || (strings.HasSuffix(label, " · mac-a") && strings.Count(label, " · ") == 1) {
			t.Fatalf("terminal controls for plain session: %q", label)
		}
	}
	api.mu.Lock()
	seen := append([]string(nil), api.seenSessions...)
	api.mu.Unlock()
	if !reflect.DeepEqual(seen, []string{"1111111111111111:" + fmtSince(at(-2))}) {
		t.Fatal(seen)
	}
	mustClick(t, tt, "会话")
	tt.Frame()
	if hasLabel(tt, "Codex #1111") || hasLabel(tt, "New") {
		t.Fatalf("fold closed=%v texts=%q", h.a.sessionsClosed, tt.Texts())
	}
	if !tt.HasText("Claude 在等你 · heya") {
		t.Fatal("fold hid Needs you")
	}
	// Tab reaches the waiting session row.
	tt.Key(0, ui.KeyEscape)
	found := false
	for range 30 {
		tt.Key(0, ui.KeyTab)
		if tt.Focused("Claude 在等你 · heya") {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("Tab did not reach session")
	}
}
func fmtSince(n int64) string { return strconv.FormatInt(n, 10) }

var bashPromptScreen = []string{
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and always allow access to",
	"      /tmp/heya from this project",
	"   3. Yes, and switch to auto mode",
	"   4. No",
	" Esc to cancel · Tab to amend",
}

// TestSessionsListIsCompact: one line a session under its directory, the
// directories in the order of their names, a session called by the owner's
// first words or else the agent and the start of its ID, the done ones
// already seen folded under Earlier, under their directories too, and no Mac name
// while every session is on the same one.
func TestSessionsListIsCompact(t *testing.T) {
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: []heyaapi.OwnerSession{
		{ID: "b8201c89aaaa", Repo: "ths-buy", Agent: "claude", Host: "mac-a", State: "done", Since: at(-60)},
		{ID: "7f3e0000bbbb", Repo: "ths-buy", Agent: "claude", Host: "mac-a", State: "done", Since: at(-1200), Seen: true},
		{ID: "c1", Repo: "react-h5-app", Agent: "claude", Host: "mac-a", State: "done", Since: at(-120), Seen: true},
		{ID: "c2", Repo: "doorcount", Agent: "claude", Host: "mac-a", State: "done", Since: at(-1200), Seen: true},
		{ID: "c3", Repo: "personal-memory", Agent: "claude", Host: "mac-a", State: "done", Since: at(-1320)},
		{ID: "c4", Repo: "heya", Agent: "claude", Host: "mac-a", State: "working", Since: at(0), Title: "会话发图和缓存清理"},
		{ID: "c5", Repo: "heya-confirm", Agent: "claude", Host: "mac-a", State: "working", Since: at(0)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	for _, label := range []string{"Claude #b820", "Claude #c3", "会话发图和缓存清理", "Claude #c5", "更早的 · 3"} {
		mustLabel(t, tt, label)
	}
	var last float32
	for _, heading := range []string{"heya", "heya-confirm", "personal-memory", "ths-buy"} {
		r, ok := tt.Find(heading)
		if !ok || r.Y <= last {
			t.Fatalf("directory %q missing or out of order (%v after %v)", heading, r.Y, last)
		}
		last = r.Y
	}
	if tt.HasText("react-h5-app") || tt.HasText("mac-a") {
		t.Fatalf("seen done sessions or the Mac name show: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "sessions-compact.png"))
	}
	mustClick(t, tt, "更早的 · 3")
	tt.Frame()
	// Earlier goes under its directories too.
	mustLabel(t, tt, "Claude #7f3e")
	mustLabel(t, tt, "Claude #c1")
	mustLabel(t, tt, "react-h5-app")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "sessions-earlier.png"))
	}
	// The open session's heading is what it is about, its directory under it.
	mustClick(t, tt, "会话发图和缓存清理")
	tt.Frame()
	if !tt.HasText("heya · Claude · 干活中") {
		t.Fatalf("no directory under the heading: %q", tt.Texts())
	}
}

func saveShot(t *testing.T, tt *ui.Tester, path string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, tt.Image()); err != nil {
		t.Fatal(err)
	}
}

// TestClickedSessionStaysPut: opening an unseen done session marks it seen,
// and it stays in its row, even after heya's next list sorts it last (rows go
// by directory name, then state).
func TestClickedSessionStaysPut(t *testing.T) {
	sessions := []heyaapi.OwnerSession{
		{ID: "a1", Repo: "alpha", Agent: "claude", Host: "mac-a", State: "done", Since: at(-5)},
		{ID: "b1", Repo: "beta", Agent: "claude", Host: "mac-a", State: "working", Since: at(-1)},
		{ID: "c1", Repo: "gamma", Agent: "claude", Host: "mac-a", State: "done", Since: at(-60), Seen: true},
	}
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: sessions}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	order := func() []string {
		shown, _ := h.a.splitSessions(h.a.state.Snapshot().OwnerSessions)
		var names []string
		for _, s := range shown {
			names = append(names, s.Repo)
		}
		return names
	}
	if got := order(); !reflect.DeepEqual(got, []string{"alpha", "beta"}) {
		t.Fatalf("before: %v", got)
	}
	mustClick(t, tt, "Claude #a1")
	// heya now says seen, and sorts it after everything not seen.
	api.mu.Lock()
	api.sessions.Sessions = []heyaapi.OwnerSession{sessions[1], {ID: "a1", Repo: "alpha", Agent: "claude", Host: "mac-a", State: "done", Since: at(-5), Seen: true}, sessions[2]}
	api.mu.Unlock()
	h.a.state.RefreshSessions(context.Background())
	tt.Frame()
	if got := order(); !reflect.DeepEqual(got, []string{"alpha", "beta"}) {
		t.Fatalf("after the click: %v", got)
	}
	mustLabel(t, tt, "Claude #a1")
	mustLabel(t, tt, "更早的 · 1")
	// It works and ends another turn while open: a new since, seen at once.
	// It stays listed, even after the owner opens another session.
	for _, state := range []string{"working", "done"} {
		api.mu.Lock()
		api.sessions.Sessions = []heyaapi.OwnerSession{sessions[1], {ID: "a1", Repo: "alpha", Agent: "claude", Host: "mac-a", State: state, Since: at(0), Seen: state == "done"}, sessions[2]}
		api.mu.Unlock()
		h.a.state.RefreshSessions(context.Background())
		tt.Frame()
		if got := order(); !slices.Contains(got, "alpha") {
			t.Fatalf("%s: alpha folded away: %v", state, got)
		}
	}
	mustClick(t, tt, "Claude #b1")
	tt.Frame()
	if got := order(); !slices.Contains(got, "alpha") {
		t.Fatalf("alpha folded once another opened: %v", got)
	}
}

// TestDoneNotificationOpensItsSession: the notification names the agent,
// the directory and the session's title, and clicking it opens that session.
func TestDoneNotificationOpensItsSession(t *testing.T) {
	sessions := ownerSessions()
	title, body := doneNotificationText(sessions[2])
	if title != "Claude 完成了 · work" || body != "热更新方案" {
		t.Fatalf("text: %q %q", title, body)
	}
	if _, body := doneNotificationText(heyaapi.OwnerSession{Agent: "codex", Repo: "x"}); body != "点开看看结果" {
		t.Fatalf("no title: %q", body)
	}
	id, ok := notifiedSession("heya-session:2222222222222222:1793160000000")
	if !ok || id != "2222222222222222" {
		t.Fatalf("id: %q %v", id, ok)
	}
	if _, ok := notifiedSession("heya-card:7"); ok {
		t.Fatal("a card's notification read as a session's")
	}
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: sessions}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	h.a.showSession(id)
	tt.Frame()
	if h.a.sel != sessionSel(id) || !tt.HasText("work · Claude · 干活中") {
		t.Fatalf("the session did not open: %q %q", h.a.sel, tt.Texts())
	}
}

// 删掉: the column has no Sessions group; a
// session waiting on the owner is still in Needs you.
func TestNoSessionsGroup(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.sessionsShown = false // as newAppWith leaves it
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	tt.Frame()
	if hasLabel(tt, "会话") || hasLabel(tt, "没有会话") {
		t.Fatalf("the column still has Sessions: %q", tt.Texts())
	}
}

// A waiting session says where to answer it: Heya only shows sessions.
func TestWaitingSessionSaysWhereToAnswer(t *testing.T) {
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "审查命令")
	tt.Frame()
	if !tt.HasText(locales.SessionsHandleInTerminal()) {
		t.Fatalf("a waiting session does not say where to answer: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "session-waiting.png"))
	}
	mustClick(t, tt, "热更新方案")
	tt.Frame()
	if tt.HasText(locales.SessionsHandleInTerminal()) {
		t.Fatal("a working session says it waits")
	}
}
