package english

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

func TestCircleV2FailureDoesNotFallBack(t *testing.T) {
	f := serve("{}")
	var paths []string
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		paths = append(paths, path)
		return nil, &heyaapi.Error{Status: 400}
	}
	m := quiet(f, nil)
	m.RefreshCircle()
	if !m.CircleError || len(paths) != 1 || paths[0] != "/api/circle?app=english&v=2" {
		t.Fatalf("must expose v2 failure without a legacy retry: error=%v paths=%v", m.CircleError, paths)
	}
}

func Test807Seen404StopsUntilConnected(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		if path == "/api/circle/seen" {
			return nil, &heyaapi.Error{Status: 404}
		}
		return []byte(throwCircle), nil
	}
	now := time.Now()
	m := quiet(f, func() time.Time { return now })
	m.Throws.present = func(*ui.Context) bool { return true }
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.Overlay(c, shotColors()) }, 900, 600)
	p.Event("circle-throw", throwFrame("aaaaaaaaaaaaaaaa", "egg", 1))
	tt.Frame()
	tt.Advance(time.Second)
	tt.Frame()
	tt.Frame()
	for i := 0; i < 60; i++ {
		now = now.Add(time.Second)
		tt.Advance(time.Second)
		tt.Frame()
	}
	if got := len(posted(f, "/api/circle/seen")); got != 1 {
		t.Fatalf("posts = %d, want 1", got)
	}
	if len(m.Throws.pendingSeen) != 0 || len(m.Throws.hits) != 0 {
		t.Fatal("idle overlay retains work")
	}
	p.Event("circle-throw", throwFrame("bbbbbbbbbbbbbbbb", "egg", 1))
	tt.Frame()
	tt.Advance(time.Second)
	tt.Frame()
	tt.Frame()
	if len(posted(f, "/api/circle/seen")) != 1 || len(m.Throws.pendingSeen) != 0 {
		t.Fatal("unsupported connection must drop new acknowledgements")
	}
	p.Event("connected", nil)
	m.Throws.pendingSeen = map[string]bool{"cccccccccccccccc": true}
	m.ackPlayed()
	if len(posted(f, "/api/circle/seen")) != 2 {
		t.Fatal("reconnect must try again")
	}
}

func Test807SeenBackoffCapsAndResets(t *testing.T) {
	f := serve("{}")
	fail := true
	f.answer = func(_, _ string, _ []byte) ([]byte, error) {
		if fail {
			return nil, &heyaapi.Error{Status: 503}
		}
		return []byte("{}"), nil
	}
	now := time.Now()
	m := quiet(f, func() time.Time { return now })
	m.Throws.pendingSeen = map[string]bool{"aaaaaaaaaaaaaaaa": true}
	for i, seconds := range []int{3, 6, 12, 24, 48, 60, 60} {
		m.ackPlayed()
		if len(posted(f, "/api/circle/seen")) != i+1 {
			t.Fatal("missing retry")
		}
		now = now.Add(time.Duration(seconds)*time.Second - time.Millisecond)
		m.ackPlayed()
		if len(posted(f, "/api/circle/seen")) != i+1 {
			t.Fatal("retry too early")
		}
		now = now.Add(time.Millisecond)
	}
	fail = false
	m.ackPlayed()
	if len(m.Throws.pendingSeen) != 0 {
		t.Fatal("successful ack retained")
	}
	fail = true
	m.Throws.pendingSeen["bbbbbbbbbbbbbbbb"] = true
	m.ackPlayed()
	before := len(posted(f, "/api/circle/seen"))
	now = now.Add(3 * time.Second)
	m.ackPlayed()
	if len(posted(f, "/api/circle/seen")) != before+1 {
		t.Fatal("backoff not reset")
	}
}

// Current worktree already has the requested paint. Guard actual pixels on
// the reported light background, including the drip and the white body.
func Test807EggWhiteAndDripUseOpaqueFillAndBeigeOutline(t *testing.T) {
	e := &throwEffect{item: "egg", x: 150, y: 100, s: 50,
		radii: []float64{1, 1, 1, 1, 1, 1, 1, 1}, drips: [][4]float64{{0, .18, 2, 0}}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Box(c).Fill().Background(ui.Hex("#faf6f0")).Draw(func(pt *ui.Painter, r ui.Rect) { drawStain(pt, r, e, 2.4) })
	}, 300, 300)
	tt.Frame()
	img := tt.Image()
	for _, point := range [][2]int{{125, 100}, {150, 190}} {
		r, g, b, a := img.At(point[0], point[1]).RGBA()
		if r>>8 != 255 || g>>8 != 253 || b>>8 != 246 || a>>8 != 255 {
			t.Fatalf("fill at %v: %x %x %x %x", point, r, g, b, a)
		}
	}
	found := false
	for x := 142; x <= 148; x++ {
		r, g, b, _ := img.At(x, 190).RGBA()
		if r>>8 == 200 && g>>8 == 182 && b>>8 == 148 {
			found = true
		}
	}
	if !found {
		t.Fatal("missing beige drip outline")
	}
}
