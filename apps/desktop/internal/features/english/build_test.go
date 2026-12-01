package english

import (
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/heyaapi"
)

const building = `{"jobs":[{"id":"j1","packId":"p1","title":"出差点咖啡","kind":"scene","state":"filling","done":6,"total":10}]}`

func TestBuildSubmitAndNetworkRetry(t *testing.T) {
	f := serve(`{}`)
	f.answer = func(method, path string, body []byte) ([]byte, error) {
		if method == "POST" {
			return nil, errors.New("offline")
		}
		return []byte(building), nil
	}
	m := quiet(f, nil)
	m.BuildScene = " 出差点咖啡 "
	m.SubmitBuild()
	m.SubmitBuild()
	bodies := posted(f, buildPath)
	if len(bodies) != 2 || string(bodies[0]) != string(bodies[1]) {
		t.Fatal("request changed on network retry")
	}
	var first buildRequest
	if err := json.Unmarshal(bodies[0], &first); err != nil {
		t.Fatal(err)
	}
	if first.Kind != "scene" || first.Value != "出差点咖啡" || first.Count != 10 || len(first.RequestID) != 36 {
		t.Fatal(first)
	}
	f.answer = func(method, _ string, _ []byte) ([]byte, error) {
		if method == "POST" {
			return []byte(`{"job":{"id":"j1"}}`), nil
		}
		return []byte(building), nil
	}
	m.SubmitBuild()
	if m.BuildScene != "" || m.BuildFailure != "" || len(m.BuildJobs) != 1 {
		t.Fatal("not accepted")
	}
	m.BuildText = "Hello. Bye."
	m.SubmitBuild()
	bodies = posted(f, buildPath)
	var last map[string]any
	json.Unmarshal(bodies[3], &last)
	if last["kind"] != "text" || last["count"] != nil || last["requestID"] == first.RequestID {
		t.Fatal(last)
	}
	m.BuildScene, m.BuildText = "scene", "text"
	m.SubmitBuild()
	if buildError(m.BuildFailure) != "贴英文和写场景只用一个" || len(posted(f, buildPath)) != 4 {
		t.Fatal("both sent")
	}
	m.BuildScene, m.BuildText = "", strings.Repeat("a", 4001)
	m.SubmitBuild()
	if buildError(m.BuildFailure) != buildError("too-long") {
		t.Fatal(m.BuildFailure)
	}
}
func TestBuildProgressCompletionAndRetry(t *testing.T) {
	f := serve(`{}`)
	packs, done, packFails := 0, false, true
	f.answer = func(method, path string, _ []byte) ([]byte, error) {
		if path == "/api/packs" {
			packs++
			if packFails {
				return nil, errors.New("offline")
			}
			return []byte(`{"packs":[{"id":"p1","title":"出差点咖啡","count":10}]}`), nil
		}
		if done {
			return []byte(strings.Replace(building, `"filling"`, `"done"`, 1)), nil
		}
		return []byte(building), nil
	}
	m := quiet(f, nil)
	m.RefreshBuilds()
	if !m.BuildSupported || m.BuildJobs[0].Progress() != "正在补材料 6/10" {
		t.Fatal(m.BuildJobs)
	}
	done = true
	m.RefreshBuilds()
	if m.BuildJobs[0].Progress() != "做好了：出差点咖啡" || packs != 1 || m.BuildPollError == "" {
		t.Fatal("completion")
	}
	packFails = false
	m.RefreshBuilds()
	m.RefreshBuilds()
	if packs != 2 || len(m.Packs) != 1 {
		t.Fatal("packs not refreshed exactly once after recovery", packs)
	}
	m.RetryBuild("j1")
	if len(posted(f, buildPath+"/j1/retry")) != 1 {
		t.Fatal("retry path")
	}
}
func TestBuildErrorsAndUnsupported(t *testing.T) {
	messages := map[string]string{
		"ai-unavailable": "连不上你配的 AI，看看设置里的 AI 能不能用",
		"ai-bad-output":  "AI 这次没按格式回，点重试再来一次",
		"too-long":       "太长了，先贴一段 4000 字以内的",
		"invalid":        "内容不对，换一段再试",
	}
	f := serve(`{}`)
	m := quiet(f, nil)
	for code, want := range messages {
		if got := (BuildJob{State: "failed", Error: code}).Progress(); got != want {
			t.Fatal(got)
		}
		f.answer = func(_, _ string, _ []byte) ([]byte, error) { return nil, &heyaapi.Error{Status: 400, Code: code} }
		m.BuildScene = "scene"
		m.SubmitBuild()
		if buildError(m.BuildFailure) != want {
			t.Fatal(m.BuildFailure)
		}
	}
	if (BuildJob{State: "splitting"}).Progress() != "正在拆句…" {
		t.Fatal("split")
	}
	m.BuildSupported = true
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return nil, &heyaapi.Error{Status: 404} }
	m.RefreshBuilds()
	if m.BuildSupported {
		t.Fatal("Python entry visible")
	}
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.buildEntry(c, buildColors()) }, 420, 500)
	tt.Frame()
	if tt.HasText("新建课程") {
		t.Fatal("entry rendered")
	}
}
func TestBuildHiddenDiscardsInFlight(t *testing.T) {
	f := serve(`{}`)
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(building), nil }
	fc := f.context()
	var apply func()
	fc.Update = func(fn func()) { apply = fn }
	m := NewModel(fc, nil)
	m.RefreshBuilds()
	m.Hidden()
	apply()
	if m.BuildSupported || len(m.BuildJobs) != 0 {
		t.Fatal("stale response")
	}
}
func TestBuildPollingStops(t *testing.T) {
	// Run main-thread callbacks on this test thread, just as the window does.
	updates := make(chan func(), 20)
	calls := make(chan string, 20)
	m := NewModel(features.Context{
		Get: func(ctx context.Context, path string) ([]byte, error) { calls <- path; return []byte(building), nil },
		Run: func(fn func()) { fn() }, Update: func(fn func()) { updates <- fn },
	}, nil)
	m.startBuilds()
	defer m.Hidden()
	deadline := time.After(2*buildInterval + time.Second)
	n := 0
	for n < 2 {
		select {
		case fn := <-updates:
			fn()
		case path := <-calls:
			if path == buildPath {
				n++
			}
		case <-deadline:
			t.Fatal("no 3 second poll")
		}
	}
	m.Hidden()
	timer := time.NewTimer(buildInterval + 100*time.Millisecond)
	defer timer.Stop()
	for {
		select {
		case fn := <-updates:
			fn()
		case <-calls:
			t.Fatal("poll after hidden")
		case <-timer.C:
			return
		}
	}
}
func buildColors() features.Colors {
	return features.Colors{Ground: ui.Hex("#161616"), Card: ui.Hex("#222222"), Card2: ui.Hex("#191919"), Line: ui.Hex("#383838"), ButtonLine: ui.Hex("#555555"), Ink: ui.Hex("#eeeeee"), InkStrong: ui.Hex("#ffffff"), Ink2: ui.Hex("#bbbbbb"), Ink3: ui.Hex("#888888"), Accent: ui.Hex("#929fe0"), OnAccent: ui.Hex("#161616")}
}
func TestBuildShot(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	f := serve(`{}`)
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(building), nil }
	m := quiet(f, nil)
	m.RefreshBuilds()
	p := &page{m: m, buildOpen: true}
	tt := ui.NewTesterWith(func(c *ui.Context) {
		theme := ui.DarkTheme()
		theme.Accent, theme.AccentText = buildColors().Accent, buildColors().OnAccent
		c.SetTheme(theme)
		ui.Column(c).Fill().Background(buildColors().Ground).Children(func() { p.buildPanel(c, buildColors()) })
	}, 440, 760, ui.TesterOptions{Dark: true})
	tt.Frame()
	for _, text := range []string{"新建课程", "贴一段英文", "开始生成", "正在补材料 6/10"} {
		if !tt.HasText(text) {
			t.Fatal(text, tt.Texts())
		}
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(dir, "english-build-dark.png"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, tt.Image()); err != nil {
		t.Fatal(err)
	}
}
