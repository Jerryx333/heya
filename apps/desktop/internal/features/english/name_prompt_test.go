package english

import (
	"encoding/json"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

const unnamedCircleFixture = `{"me":{"key":"me","name":"","named":false,"hidden":false},"peers":[{"key":"a","name":"小王","online":true,"today":12,"streak":5}],"prefs":{"notifyStarts":false}}`

// namePrompt is the entry page with the companions answered: unnamed or named,
// and the Mac account's name is example-user.
func namePrompt(t *testing.T, named bool) (*Model, *page, features.Colors, *fake) {
	t.Helper()
	old := macAccountName
	macAccountName = func() string { return "example-user" }
	t.Cleanup(func() { macAccountName = old })
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true}`), nil
		case path == "/api/circle?app=english&v=2":
			if named {
				return []byte(circleFixture), nil
			}
			return []byte(unnamedCircleFixture), nil
		}
		return []byte(batch), nil
	}}
	m := quiet(f, nil)
	m.RefreshCircle()
	p := &page{m: m}
	col := features.Colors{Ground: ui.Hex("#FAF6F0"), Card: ui.Hex("#FFFDF9"), Card2: ui.Hex("#F3ECE3"), Line: ui.RGBA(0x6E, 0x50, 0x32, 0.13), ButtonLine: ui.RGBA(0x6E, 0x50, 0x32, 0.22), Ink: ui.Hex("#2B2420"), InkStrong: ui.Hex("#1F1A17"), Ink2: ui.Hex("#76695E"), Ink3: ui.Hex("#8A7C70"), Accent: ui.Hex("#BA4A2A"), OnAccent: ui.Hex("#FFFFFF"), Online: ui.Hex("#5F8A6A"), Amber: ui.Hex("#B07A2E")}
	return m, p, col, f
}

func entryTester(p *page, col features.Colors) *ui.Tester {
	return entryTesterAt(p, col, 1200, 760)
}

// entryTesterAt is the entry at a window size; the page keeps that width, as
// its own window or its column gives it.
func entryTesterAt(p *page, col features.Colors, w, h int) *ui.Tester {
	p.w = float32(w)
	return ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Background(col.Ground).Children(func() { p.entry(c, col) })
	}, w, h)
}

// warmDark is Heya's warm theme in the dark (internal/ui/kit/theme.go), for the shot.
func warmDark() features.Colors {
	return features.Colors{
		Ground: ui.Hex("#1A1512"), Nav: ui.Hex("#16120F"), Card: ui.Hex("#231D19"), Card2: ui.Hex("#2C2520"),
		Line: ui.RGBA(0xFF, 0xEB, 0xD7, 0.09), ButtonLine: ui.RGBA(0xFF, 0xEB, 0xD7, 0.18),
		Ink: ui.Hex("#C4BAAF"), InkStrong: ui.Hex("#B5AB9F"), Ink2: ui.Hex("#978A7D"), Ink3: ui.Hex("#85776B"),
		Accent: ui.Hex("#B07462"), OnAccent: ui.Hex("#1A1512"), Danger: ui.Hex("#D9826E"),
		Online: ui.Hex("#8FB79A"), Amber: ui.Hex("#E0A85A"),
	}
}

//: an unnamed companion gets the prompt under the numbers, before
// free practice, with the Mac account's name already filled in; the button
// saves it as a visible name.
func TestEntryNamePrompt(t *testing.T) {
	m, p, col, f := namePrompt(t, false)
	if m.Circle == nil || m.Circle.Me == nil || m.Circle.Me.Named || m.CircleNameDraft != "example-user" {
		t.Fatal(m.Circle, m.CircleNameDraft)
	}
	tt := entryTester(p, col)
	tt.Frame()
	if !tt.HasText("起个名字，朋友才看得到你") || !tt.HasText("同伴只看到你练了几句") || !tt.HasText("就叫这个") {
		t.Fatal(tt.Texts())
	}
	card, ok := tt.Find("起个名字，朋友才看得到你")
	today, okToday := tt.Find("自由练")
	if !ok || !okToday || card.Y >= today.Y {
		t.Fatalf("prompt card at %v, free practice at %v", card, today)
	}
	if err := tt.Click("就叫这个"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	bodies := posted(f, "/api/circle/profile")
	if len(bodies) != 1 {
		t.Fatal(f.calls)
	}
	var got map[string]any
	if err := json.Unmarshal(bodies[0], &got); err != nil || got["name"] != "example-user" || got["hidden"] != false {
		t.Fatal(string(bodies[0]), err)
	}
}

// In a wide window the field and its small button sit beside the words
//: the prompt takes one line, not the whole card.
func TestEntryNamePromptWideLayout(t *testing.T) {
	_, p, col, _ := namePrompt(t, false)
	tt := entryTester(p, col)
	tt.Frame()
	tt.Frame()
	title, okTitle := tt.Find("起个名字，朋友才看得到你")
	claim, okClaim := tt.Find("就叫这个")
	field, okField := tt.AccessByRole(ui.RoleTextField, "我的名字")
	if !okTitle || !okClaim || !okField {
		t.Fatalf("title %v, claim %v, field %v", okTitle, okClaim, okField)
	}
	if claim.X <= title.X+title.W || field.Bounds.X <= title.X+title.W {
		t.Fatalf("field %v and button %v not beside the words %v", field.Bounds, claim, title)
	}
	if field.Bounds.W < 175 || field.Bounds.W > 185 {
		t.Fatalf("field %v is not the compact 180", field.Bounds)
	}
}

// At the column's 420 the field and button move under the words:
// nothing is squeezed or cut off.
func TestEntryNamePromptNarrowLayout(t *testing.T) {
	_, p, col, _ := namePrompt(t, false)
	tt := entryTesterAt(p, col, 420, 760)
	tt.Frame()
	tt.Frame()
	title, okTitle := tt.Find("起个名字，朋友才看得到你")
	claim, okClaim := tt.Find("就叫这个")
	field, okField := tt.AccessByRole(ui.RoleTextField, "我的名字")
	if !okTitle || !okClaim || !okField {
		t.Fatalf("title %v, claim %v, field %v", okTitle, okClaim, okField)
	}
	if claim.Y < title.Y+title.H || field.Bounds.Y < title.Y+title.H {
		t.Fatalf("field %v and button %v did not move under the words %v", field.Bounds, claim, title)
	}
	for _, box := range []ui.Rect{claim, field.Bounds} {
		if box.X < 0 || box.X+box.W > 420 || box.W <= 0 {
			t.Fatalf("%v is cut off in 420", box)
		}
	}
	if field.Bounds.H < 30 || field.Bounds.H > 40 {
		t.Fatalf("field %v is not a normal control's height", field.Bounds)
	}

	// The English words and button fit too.
	englishLocale(t)
	tt = entryTesterAt(p, col, 420, 760)
	tt.Frame()
	tt.Frame()
	etitle, okTitle := tt.Find("Choose a name so friends can see you")
	eclaim, okClaim := tt.Find("Use this name")
	efield, okField := tt.AccessByRole(ui.RoleTextField, "My name")
	if !okTitle || !okClaim || !okField {
		t.Fatalf("title %v, claim %v, field %v", okTitle, okClaim, okField)
	}
	if eclaim.Y < etitle.Y+etitle.H || efield.Bounds.Y < etitle.Y+etitle.H {
		t.Fatalf("field %v and button %v did not move under the words %v", efield.Bounds, eclaim, etitle)
	}
	for _, box := range []ui.Rect{eclaim, efield.Bounds} {
		if box.X < 0 || box.X+box.W > 420 || box.W <= 0 {
			t.Fatalf("%v is cut off in 420", box)
		}
	}
}

// A named companion sees no prompt.
func TestEntryNamePromptGoneWhenNamed(t *testing.T) {
	m, p, col, _ := namePrompt(t, true)
	if m.Circle == nil || m.Circle.Me == nil || !m.Circle.Me.Named || m.CircleNameDraft != "" {
		t.Fatal(m.Circle, m.CircleNameDraft)
	}
	tt := entryTester(p, col)
	tt.Frame()
	if tt.HasText("起个名字，朋友才看得到你") || tt.HasText("就叫这个") {
		t.Fatal(tt.Texts())
	}
}

// The bottom companions card keeps only its title and list when unnamed
//: the prompt above is the one place to name yourself.
func TestCircleCardHasNoNameInput(t *testing.T) {
	_, p, col, _ := namePrompt(t, false)
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Background(col.Ground).Children(func() { p.circle(c, col) })
	}, 420, 500)
	tt.Frame()
	if !tt.HasText("一起练") || !tt.HasText("小王") {
		t.Fatal(tt.Texts())
	}
	for _, gone := range []string{"起个名字，让一起练的人认出你", "确定", "我的名字"} {
		if tt.HasText(gone) {
			t.Fatal(gone, tt.Texts())
		}
	}
}

// The field starts with the Mac account's full name, shortened to what the
// service takes, and falls back to the short name.
func TestCircleNameFromMacAccount(t *testing.T) {
	long := strings.Repeat("王", 25)
	for _, c := range []struct {
		full, short, want string
	}{
		{"张三", "zhangsan", "张三"},
		{"", "zhangsan", "zhangsan"},
		{"  ", "zhangsan", "zhangsan"},
		{"A\nB\tC", "short", "ABC"},
		{"\x00\x01", "fallback", "fallback"},
		{long, "short", strings.Repeat("王", 20)},
		{"  张三  ", "short", "张三"},
	} {
		if got := cleanCircleName(c.full, c.short); got != c.want {
			t.Fatal(c.full, c.short, got)
		}
	}
}

// A name the owner typed or cleared stays as it is when the circle refreshes
//: the Mac account's name only fills the field once.
func TestCircleNameDraftKept(t *testing.T) {
	m, _, _, _ := namePrompt(t, false)
	m.CircleNameDraft = ""
	m.circleDraftFilled = true
	m.RefreshCircle()
	if m.CircleNameDraft != "" {
		t.Fatal(m.CircleNameDraft)
	}
}

// TestEntryNamePromptShot: HEYA_SHOT=<目录> writes the unnamed entry page in
// the warm light and dark at 1200×760 and in the light at 420 wide.
func TestEntryNamePromptShot(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	_, p, col, _ := namePrompt(t, false)
	shot := func(name string, w, h int, col features.Colors) {
		tt := entryTesterAt(p, col, w, h)
		tt.Frame()
		tt.Frame()
		if !tt.HasText("起个名字，朋友才看得到你") {
			t.Fatal(tt.Texts())
		}
		file, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		if err := png.Encode(file, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	shot("name-v2-light.png", 1200, 760, col)
	shot("name-v2-dark.png", 1200, 760, warmDark())
	shot("name-v2-narrow.png", 420, 760, col)
}
