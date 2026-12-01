package english

import (
	"encoding/json"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

const circleFixture = `{"me":{"key":"me","name":"我","named":true,"hidden":true},"peers":[{"key":"a","name":"小王","online":true,"active":true,"today":12,"streak":5},{"key":"b","name":"小李","online":true,"active":false,"today":3,"streak":2},{"key":"c","name":"阿青","online":false,"active":false,"today":0,"streak":0}],"prefs":{"notifyStarts":true}}`

func TestCircle(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, path string, _ []byte) ([]byte, error) { return []byte(circleFixture), nil }
	m := quiet(f, nil)
	m.RefreshCircle()
	if m.Circle == nil || m.Circle.Me == nil || !m.Circle.Me.Hidden || m.Circle.Summary() != "2 人在线：小王、小李" || !m.Circle.Peers[0].Active {
		t.Fatal(m.Circle)
	}
	m.Circle.Peers[0].Name = strings.Repeat("王", 20)
	if !strings.HasSuffix(m.Circle.Summary(), "…等 2 人") {
		t.Fatal(m.Circle.Summary())
	}
	m.Circle.Peers = nil
	if m.Circle.Summary() != "现在没人在线" {
		t.Fatal(m.Circle.Summary())
	}
	m.RefreshCircle()
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return nil, errors.New("offline") }
	m.RefreshCircle()
	if m.Circle != nil || !m.CircleError {
		t.Fatal("stale circle")
	}
}
func TestCircleFirstName(t *testing.T) {
	f := serve("{}")
	m := quiet(f, nil)
	m.SaveCircle("/api/circle/profile", map[string]any{"name": "", "hidden": false})
	if len(posted(f, "/api/circle/profile")) != 0 {
		t.Fatal("empty name sent")
	}
	m.SaveCircle("/api/circle/profile", map[string]any{"name": "小王", "hidden": false})
	var got map[string]any
	json.Unmarshal(posted(f, "/api/circle/profile")[0], &got)
	if got["name"] != "小王" || got["hidden"] != false {
		t.Fatal(got)
	}
}
func TestCompletionRetry(t *testing.T) {
	f := serve(`{"today":{"typed":1}}`)
	attempts := 0
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		if path == "/api/typing" {
			attempts++
			if attempts == 1 {
				return nil, errors.New("offline")
			}
		}
		return []byte(`{"today":{"typed":1}}`), nil
	}
	m := quiet(f, nil)
	m.record("a")
	m.record("b")
	bodies := posted(f, "/api/typing")
	if len(bodies) != 3 || string(bodies[0]) != string(bodies[1]) {
		t.Fatal(bodies)
	}
	var a, b map[string]any
	json.Unmarshal(bodies[0], &a)
	json.Unmarshal(bodies[2], &b)
	if len(a["completionID"].(string)) != 36 || a["completionID"] == b["completionID"] {
		t.Fatal(a, b)
	}
}

// Everyone is listed, away or not: each row says which in words, so 「现在没人
// 在线」 above a name does not read as a contradiction.
func TestCircleRowsSayStatus(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(circleFixture), nil }
	m := quiet(f, nil)
	m.RefreshCircle()
	p := &page{m: m}
	col := features.Colors{Ink: ui.Hex("#eeeeee"), Ink2: ui.Hex("#bbbbbb"), Ink3: ui.Hex("#888888"), Accent: ui.Hex("#929fe0")}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Children(func() { p.circle(c, col) }) }, 420, 500)
	tt.Frame()
	// Each once on the dot (its label) and once in words on the row.
	texts := tt.Texts()
	for _, want := range []string{"正在练", "在线", "离线"} {
		n := 0
		for _, text := range texts {
			if text == want || strings.HasPrefix(text, want+" · ") {
				n++
			}
		}
		if n != 2 {
			t.Fatal(want, n, texts)
		}
	}
}

//: an away companion's row says when their page was last open.
func TestCircleSeenAgo(t *testing.T) {
	now := time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	for _, c := range []struct {
		seen   int64
		zh, en string
	}{
		{0, "离线", "Offline"},
		{ago(20 * time.Second), "刚刚在线", "Seen just now"},
		{ago(-time.Minute), "刚刚在线", "Seen just now"}, // a cloud clock ahead of this Mac
		{ago(5 * time.Minute), "5 分钟前在线", "Seen 5m ago"},
		{ago(3*time.Hour + 59*time.Minute), "3 小时前在线", "Seen 3h ago"},
		{ago(25 * time.Hour), "1 天前在线", "Seen 1 day ago"},
		{ago(9 * 24 * time.Hour), "9 天前在线", "Seen 9 days ago"},
	} {
		if got := seenAgo(c.seen, now); got != c.zh {
			t.Fatal(c.seen, got)
		}
		i18n.SetLocaleFunc(func() string { return "en" })
		got := seenAgo(c.seen, now)
		i18n.SetLocaleFunc(func() string { return "" })
		if got != c.en {
			t.Fatal(c.seen, got)
		}
	}
	var v CircleView
	if err := json.Unmarshal([]byte(`{"peers":[{"key":"c","name":"阿青","seen":1794720694056}]}`), &v); err != nil || v.Peers[0].Seen != 1794720694056 {
		t.Fatal(v, err)
	}
}

func TestCircleShot(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	f := serve("{}")
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(circleFixture), nil }
	m := quiet(f, nil)
	m.RefreshCircle()
	m.Circle.Peers = append(m.Circle.Peers, CirclePeer{Key: "d", Name: "Mia", Today: 4, Streak: 1, Seen: time.Now().Add(-3 * time.Hour).UnixMilli()})
	m.Circle.Peers = append(m.Circle.Peers, CirclePeer{Key: "e", Name: "Leo", Away: true, Today: 2, Streak: 3, Seen: time.Now().Add(-6 * time.Minute).UnixMilli()})
	p := &page{m: m}
	dark := features.Colors{Ground: ui.Hex("#161616"), Card: ui.Hex("#222222"), Card2: ui.Hex("#2c2c2c"), Line: ui.Hex("#333333"), Ink: ui.Hex("#eeeeee"), InkStrong: ui.Hex("#ffffff"), Ink2: ui.Hex("#bbbbbb"), Ink3: ui.Hex("#888888"), Accent: ui.Hex("#929fe0"), Online: ui.Hex("#7fb08a"), Amber: ui.Hex("#d9a35a")}
	// Heya's warm light theme (internal/ui/kit/theme.go), the one the owner uses.
	light := features.Colors{Ground: ui.Hex("#FAF6F0"), Card: ui.Hex("#FFFDF9"), Card2: ui.Hex("#F3ECE3"), Line: ui.RGBA(0x6E, 0x50, 0x32, 0.13), Ink: ui.Hex("#2B2420"), InkStrong: ui.Hex("#1F1A17"), Ink2: ui.Hex("#76695E"), Ink3: ui.Hex("#8A7C70"), Accent: ui.Hex("#BA4A2A"), Online: ui.Hex("#5F8A6A"), Amber: ui.Hex("#B07A2E")}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	for name, col := range map[string]features.Colors{"english-circle-dark.png": dark, "english-circle-light.png": light} {
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Column(c).Fill().Padding(20).Background(col.Ground).Children(func() { p.circle(c, col) })
		}, 420, 470)
		tt.Frame()
		if !tt.HasText("你现在对别人隐身") || !tt.HasText("正在练") || !tt.HasText("3 小时前在线") || !tt.HasText("离开 · 6 分钟前在线") {
			t.Fatal(tt.Texts())
		}
		file, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := png.Encode(file, tt.Image()); err != nil {
			t.Fatal(err)
		}
		file.Close()
	}
}

func TestCircleHiddenDiscardsInFlight(t *testing.T) {
	f := serve("{}")
	fc := f.context()
	var apply func()
	fc.Update = func(fn func()) { apply = fn }
	m := NewModel(fc, nil)
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(circleFixture), nil }
	m.RefreshCircle()
	m.Hidden()
	apply()
	if m.Circle != nil {
		t.Fatal("hidden page accepted old presence")
	}
	f.answer = func(_, _ string, _ []byte) ([]byte, error) {
		return []byte(`{"me":null,"peers":[],"prefs":{"notifyStarts":false}}`), nil
	}
	m.fc.Update = func(fn func()) { fn() }
	m.RefreshCircle()
	if m.Circle == nil || m.Circle.Me != nil {
		t.Fatal("no-cloud response")
	}
}

//: an away person sorts between online and offline, is not counted in
// 「N 人在线」, and their row spells out 「离开 · N 分钟前在线」 in both languages.
func TestCircleAwaySortingCountAndText(t *testing.T) {
	seen := time.Now().Add(-5*time.Minute - 30*time.Second).UnixMilli()
	fixture := `{"me":{"key":"me","name":"我","named":true,"hidden":true},"peers":[
		{"key":"c","name":"离线者","online":false,"active":false,"today":0,"streak":0},
		{"key":"b","name":"离开者","online":false,"active":false,"away":true,"seen":` + strconv.FormatInt(seen, 10) + `,"today":1,"streak":2},
		{"key":"a","name":"在线者","online":true,"active":false,"today":3,"streak":4}
	],"prefs":{"notifyStarts":true}}`
	f := serve("{}")
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(fixture), nil }
	m := quiet(f, nil)
	m.RefreshCircle()
	v := m.Circle
	if len(v.Peers) != 3 || v.Peers[0].Name != "在线者" || v.Peers[1].Name != "离开者" || v.Peers[2].Name != "离线者" {
		t.Fatal("want online, away, offline", v.Peers)
	}
	if v.Summary() != "1 人在线：在线者" {
		t.Fatal("away counted as online", v.Summary())
	}

	p := &page{m: m}
	col := features.Colors{Ink: ui.Hex("#eeeeee"), Ink2: ui.Hex("#bbbbbb"), Ink3: ui.Hex("#888888"), Accent: ui.Hex("#929fe0"), Amber: ui.Hex("#d9a35a")}
	render := func() []string {
		tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Children(func() { p.circle(c, col) }) }, 420, 500)
		tt.Frame()
		return tt.Texts()
	}
	count := func(texts []string, want string) int {
		n := 0
		for _, text := range texts {
			if text == want || strings.HasPrefix(text, want+" · ") {
				n++
			}
		}
		return n
	}
	if n := count(render(), "离开 · 5 分钟前在线"); n != 2 { // once on the dot's label, once in words
		t.Fatal("away text", n)
	}
	// English uses the same seen wording as the offline rows.
	i18n.SetLocaleFunc(func() string { return "en" })
	n := count(render(), "Away · Seen 5m ago")
	i18n.SetLocaleFunc(func() string { return "" })
	if n != 2 {
		t.Fatal("English away text", n)
	}
}

//: the page poll carries away=1 only when idle >= 300 s or locked.
// Unreadable idle data counts as recent input, so we never guess away.
func TestCircleRefreshSendsAwayFlag(t *testing.T) {
	fixture := `{"me":{"key":"me","name":"我","named":true,"hidden":true},"peers":[],"prefs":{"notifyStarts":true}}`
	for _, tc := range []struct {
		name          string
		idle          float64
		locked        bool
		wantAwayParam bool
		wantIdle      string // the idle param, "" for none
	}{
		{"recent input", 12, false, false, "&idle=12"},
		{"just under five minutes", 299.9, false, false, "&idle=299"},
		{"five minutes idle", 300, false, true, "&idle=300"},
		{"locked", 12, true, true, "&idle=12"},
		{"idle unreadable", -1, false, false, ""},
		{"idle over a day", 200000, false, true, "&idle=86400"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var gotPath string
			f := serve("{}")
			f.answer = func(_, path string, _ []byte) ([]byte, error) { gotPath = path; return []byte(fixture), nil }
			m := quiet(f, nil)
			m.fc.InputIdle = func() (float64, bool) { return tc.idle, tc.locked }
			m.RefreshCircle()
			if got := strings.Contains(gotPath, "away=1"); got != tc.wantAwayParam {
				t.Fatalf("path %q: away=%v, want %v", gotPath, got, tc.wantAwayParam)
			}
			if got := strings.Contains(gotPath, "idle="); got != (tc.wantIdle != "") || (tc.wantIdle != "" && !strings.HasSuffix(gotPath, tc.wantIdle)) {
				t.Fatalf("path %q, want idle %q", gotPath, tc.wantIdle)
			}
		})
	}
}
