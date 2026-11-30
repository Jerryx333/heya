package english

import (
	"encoding/json"
	"github.com/egoist/mygo/ui"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const courseCatalog = `{"version":2,"courses":[{"id":"xingrong","title":"星荣英语","lessons":[{"pack":"l1","lesson":1,"title":"第1课","count":3,"position":0,"studied":2},{"pack":"l3","lesson":3,"title":"第3课","count":3,"position":0,"studied":0},{"pack":"l2","lesson":2,"title":"第2课","count":3,"position":1,"studied":1}]}],"packs":[{"id":"own","title":"自己写的课","count":10,"position":2,"studied":1}],"current":"l2"}`

func TestCourseCatalogAndCurrent(t *testing.T) {
	var c Catalog
	if err := json.Unmarshal([]byte(courseCatalog), &c); err != nil {
		t.Fatal(err)
	}
	m := quiet(serve(`{}`), nil)
	m.Settings.Source = "own"
	m.applyCatalog(c, true)
	if m.Settings.Source != "l2" || len(m.Packs) != 1 || len(m.Courses) != 1 {
		t.Fatal(m.Settings.Source, m.Packs, m.Courses)
	}
	got := []string{}
	for _, l := range m.Courses[0].Lessons {
		got = append(got, l.Pack)
	}
	if !reflect.DeepEqual(got, []string{"l2", "l1", "l3"}) {
		t.Fatal(got)
	}
	if p := m.selectedPack(); p.Position != 1 || p.Studied != 1 {
		t.Fatal(p)
	}
	m.Settings.Source = "own"
	m.applyCatalog(c, false)
	if m.Settings.Source != "own" {
		t.Fatal("refresh lost selection")
	}
}

func TestCourseStagesAndSizes(t *testing.T) {
	item := Item{Text: "A full sentence", Steps: []Step{{Text: "word", Kind: "word"}, {Text: "a phrase", Kind: "phrase"}}}
	for _, tc := range []struct {
		mode   Mode
		stages StageChoice
		kinds  []string
	}{
		{ModeWord, StageChoice{}, []string{"word", "phrase", "sentence"}},
		{ModeMixed, StageChoice{}, []string{"phrase", "sentence"}},
		{ModeSentence, StageChoice{}, []string{"sentence"}},
		{ModeCustom, StageChoice{Word: true}, []string{"word"}},
		{ModeCustom, StageChoice{Phrase: true}, []string{"phrase"}},
		{ModeCustom, StageChoice{Word: true, Sentence: true}, []string{"word", "sentence"}},
		{ModeCustom, StageChoice{}, []string{"sentence"}},
	} {
		var kinds []string
		for _, s := range item.StagesFor(tc.mode, tc.stages) {
			kinds = append(kinds, s.Kind)
		}
		if !reflect.DeepEqual(kinds, tc.kinds) {
			t.Fatal(tc, kinds)
		}
	}
	for _, tc := range []struct {
		size, custom string
		n            int
		ok           bool
	}{
		{"5", "", 5, true}, {"10", "", 10, true}, {"20", "", 20, true}, {"all", "", 0, true},
		{"custom", "1", 1, true}, {"custom", "61", 61, true}, {"custom", "0", 0, false}, {"custom", "62", 62, false}, {"custom", "no", 0, false},
	} {
		s := DefaultSettings()
		s.RoundSize, s.CustomSize = tc.size, tc.custom
		n, ok := s.lessonLimit(61)
		if n != tc.n || ok != tc.ok {
			t.Fatal(tc, n, ok)
		}
	}
	s := DefaultSettings()
	s.RoundSize, s.CustomSize = "custom", "17"
	file := filepath.Join(t.TempDir(), "settings.json")
	s.Save(file)
	if got := LoadSettings(file); got.RoundSize != "custom" || got.CustomSize != "17" {
		t.Fatal(got)
	}
}

func TestLessonProgressDoneRestart(t *testing.T) {
	position, studied := 1, 0
	f := &fake{answer: func(method, path string, body []byte) ([]byte, error) {
		if path == "/api/packs" {
			b, _ := json.Marshal(Catalog{Current: "lesson", Packs: []Pack{{ID: "lesson", Title: "Lesson", Count: 3, Position: position, Studied: studied}}})
			return b, nil
		}
		if path == "/api/lesson" {
			var got struct {
				Pack          string
				Position      *int
				Done, Restart bool
			}
			_ = json.Unmarshal(body, &got)
			if got.Pack != "lesson" {
				t.Errorf("wrong pack: %s", got.Pack)
			}
			if got.Done {
				position = 0
				studied++
			} else if got.Restart {
				position = 0
			} else if got.Position != nil {
				position = *got.Position
			}
			return []byte(`{"ok":true}`), nil
		}
		if strings.HasPrefix(path, "/api/practice?") {
			return []byte(`{"version":1,"items":[{"id":"b","text":"Hello","zh":"你好"}]}`), nil
		}
		return []byte(`{"ok":true,"today":{"typed":1,"seconds":1,"streak":1}}`), nil
	}}
	m := quiet(f, nil)
	m.Mode = ModeSentence
	m.Resume()
	if m.roundFrom != 1 || m.Phase != Typing {
		t.Fatal(m.roundFrom, m.Phase)
	}
	typeText(m, "hello")
	if position != 2 || studied != 0 {
		t.Fatal(position, studied)
	}
	m.Skip()
	m.Again()
	if m.roundFrom != 2 {
		t.Fatal(m.roundFrom)
	}
	typeText(m, "hello")
	if position != 0 || studied != 1 || !m.LessonDone {
		t.Fatal(position, studied, m.LessonDone)
	}
	m.Skip()
	m.Restart()
	if position != 0 || studied != 1 || m.roundFrom != 0 {
		t.Fatal(position, studied)
	}
	calls := strings.Join(f.calls, "\n")
	for _, path := range []string{"pack=lesson&from=1&limit=5", "pack=lesson&from=2&limit=5", "pack=lesson&from=0&limit=5"} {
		if !strings.Contains(calls, path) {
			t.Fatal(calls)
		}
	}
	if len(posted(f, "/api/lesson")) != 3 {
		t.Fatal(posted(f, "/api/lesson"))
	}
}

func TestCourseEntryShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	m, p, col := widePage()
	var catalog Catalog
	_ = json.Unmarshal([]byte(courseCatalog), &catalog)
	m.applyCatalog(catalog, true)
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Background(col.Ground).Children(func() { p.entry(c, col) }) }, 420, 900)
	tt.Frame()
	tt.Frame()
	save := func(name string) {
		f, e := os.Create(filepath.Join(dir, name))
		if e != nil {
			t.Fatal(e)
		}
		defer f.Close()
		if e = png.Encode(f, tt.Image()); e != nil {
			t.Fatal(e)
		}
	}
	save("english-entry.png")
	if !tt.HasText("接着练") {
		t.Fatal("missing primary button text", tt.Texts())
	}
	lesson, ok := tt.AccessByRole(ui.RolePopUpButton, "课")
	if !ok {
		t.Fatal("missing lesson picker")
	}
	r := lesson.Bounds
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	tt.Frame()
	lesson, _ = tt.AccessByRole(ui.RolePopUpButton, "课")
	if !lesson.Expanded {
		t.Fatal("lesson picker did not expand")
	}
	lastY := float32(-1)
	for _, lesson := range m.Courses[0].Lessons {
		label := zh.CardsLessonInfo(lesson.Lesson, lesson.Position*100/max(1, lesson.Count), lesson.Studied)
		item, ok := tt.AccessByRole(ui.RoleMenuItemRadio, label)
		row := item.Bounds
		if !ok || row.Y <= lastY {
			t.Fatalf("missing or out-of-order lesson %q: %v", label, tt.Texts())
		}
		lastY = row.Y
	}
	save("english-lessons.png")
}

func TestInvalidCustomSizeReturnsToEntry(t *testing.T) {
	for _, value := range []string{"0", "7", "bad"} {
		f := &fake{answer: func(method, path string, body []byte) ([]byte, error) {
			if path == "/api/packs" {
				return []byte(courseCatalog), nil
			}
			t.Errorf("invalid size sent %s %s", method, path)
			return []byte(`{}`), nil
		}}
		m := quiet(f, nil)
		m.Settings.RoundSize, m.Settings.CustomSize = "custom", value
		m.Restart()
		if m.Phase != Entry || m.Failure != nil {
			t.Fatal(value, m.Phase, m.Failure)
		}
	}
}
