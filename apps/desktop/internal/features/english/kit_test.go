package english

import (
	"encoding/json"
	"testing"

	"github.com/egoist/mygo/ui"
)

func clickEnglish(t *testing.T, tt *ui.Tester, label string) {
	t.Helper()
	if err := tt.Click(label); err != nil {
		t.Fatal(err, tt.Texts())
	}
	tt.Frame()
}

func openCourseActions(test *testing.T, tt *ui.Tester, title string) {
	test.Helper()
	clickEnglish(test, tt, t().StoreActions+" · "+title)
}

func TestEnglishEntryMenuSelection(t *testing.T) {
	m, p, col := widePage()
	var catalog Catalog
	if err := json.Unmarshal([]byte(courseCatalog), &catalog); err != nil {
		t.Fatal(err)
	}
	m.applyCatalog(catalog, true)
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, col) }, 420, 900)
	tt.Frame()
	initial := m.Settings.Source
	choices := m.Courses[0].Lessons
	label := func(i int) string {
		l := choices[i]
		return zh.CardsLessonInfo(l.Lesson, l.Position*100/max(1, l.Count), l.Studied)
	}
	verify := func(current string) {
		t.Helper()
		trigger, ok := tt.AccessByRole(ui.RolePopUpButton, zh.CardsLesson)
		if !ok {
			t.Fatal("missing lesson menu")
		}
		r := trigger.Bounds
		tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
		tt.Frame()
		for i, lesson := range choices {
			item, ok := tt.AccessByRole(ui.RoleMenuItemRadio, label(i))
			if !ok || item.Checked != (lesson.Pack == current) {
				t.Fatalf("lesson %s checked=%v present=%v, current=%s", lesson.Pack, item.Checked, ok, current)
			}
		}
		if !tt.HasText("✓") {
			t.Fatal("missing visible checkmark")
		}
	}
	verify(initial)
	next := 1
	if choices[next].Pack == initial {
		next = 0
	}
	clickEnglish(t, tt, label(next))
	if m.Settings.Source != choices[next].Pack {
		t.Fatal(m.Settings.Source, choices[next].Pack)
	}
	verify(choices[next].Pack)
}

func TestEnglishPracticeCloseTopRight(t *testing.T) {
	m, p, col := widePage()
	m.Start(ModeWord)
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 700)
	tt.Frame()
	tt.Frame()
	close, ok := tt.AccessByRole(ui.RoleButton, zh.PageExit)
	gear, hasGear := tt.AccessByRole(ui.RoleButton, zh.CardsSettings)
	if !ok || !hasGear || close.Bounds.X < 365 || close.Bounds.X <= gear.Bounds.X || close.Bounds.Y > 35 {
		t.Fatal(close, gear)
	}
	clickEnglish(t, tt, zh.PageExit)
	if m.Phase != Entry || !tt.HasText(zh.CardsFree) {
		t.Fatal(m.Phase, tt.Texts())
	}
}

func TestEnglishStoreCloseAndCourseActions(t *testing.T) {
	f := &fake{answer: func(_, path string, _ []byte) ([]byte, error) {
		switch path {
		case "/api/store":
			return []byte(storeFixture), nil
		case "/api/packs":
			return []byte(courseCatalog), nil
		default:
			return []byte(`{"ok":true}`), nil
		}
	}}
	m := quiet(f, nil)
	m.LoadEntry()
	m.entryShown = true
	p := &page{m: m}
	p.openStore()
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, buildColors()) }, 420, 700)
	tt.Frame()
	tt.Frame()
	if !tt.HasText("从日常问候开始，一句句开口 · " + zh.StoreInfo(6, 120, 240000)) {
		t.Fatal("description and counts on one line without the full stop", tt.Texts())
	}
	for _, action := range []string{zh.StoreDownload, zh.StoreUpdate} {
		clickEnglish(t, tt, action)
	}
	installs := posted(f, "/api/store/install")
	if len(installs) != 2 || !storeRequestNames(installs[0], "daily") || !storeRequestNames(installs[1], "travel") {
		t.Fatalf("wrong installs: %q", installs)
	}
	openCourseActions(t, tt, "工作英语")
	clickEnglish(t, tt, zh.StoreRemove)
	if len(posted(f, "/api/store/remove")) != 0 || !tt.HasText(zh.StoreConfirm) {
		t.Fatal("delete must require confirmation")
	}
	clickEnglish(t, tt, zh.StoreRemove)
	removals := posted(f, "/api/store/remove")
	if len(removals) != 1 || !storeRequestNames(removals[0], "work") {
		t.Fatalf("wrong removals: %q", removals)
	}
	close, ok := tt.AccessByRole(ui.RoleButton, zh.StoreClose)
	if !ok || close.Bounds.X < 365 || close.Bounds.Y > 35 {
		t.Fatal(close)
	}
	clickEnglish(t, tt, zh.StoreClose)
	if p.storeOpen || !tt.HasText(zh.CardsFree) {
		t.Fatal(p.storeOpen, tt.Texts())
	}
}

func storeRequestNames(body []byte, id string) bool {
	var request struct{ ID string }
	return json.Unmarshal(body, &request) == nil && request.ID == id
}

func TestEnglishCircleHistoryLink(t *testing.T) {
	f := serve("{}")
	const history = `,"log":[{"dir":"in","item":"coffee","n":3,"peer":{"name":"el"}}]}`
	f.answer = func(_, _ string, _ []byte) ([]byte, error) {
		return []byte(throwCircle[:len(throwCircle)-1] + history), nil
	}
	m := quiet(f, nil)
	m.RefreshCircle()
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { p.circle(c, buildColors()) })
	}, 420, 700)
	tt.Frame()
	log := tw().GiftHit("el", tw().Many("coffee", 3))
	if _, ok := tt.AccessByRole(ui.RoleLink, tw().History); !ok || tt.HasText(log) {
		t.Fatal("missing history link or record already visible", tt.Texts())
	}
	clickEnglish(t, tt, tw().History)
	if !m.Throws.showLog || !tt.HasText(log) {
		t.Fatal(m.Throws.showLog, tt.Texts())
	}
	clickEnglish(t, tt, tw().History)
	if m.Throws.showLog || tt.HasText(log) {
		t.Fatal("history did not close")
	}
}

func TestEnglishNarrowEntryAndPractice(t *testing.T) {
	for _, width := range []int{340, 420} {
		m, p, col := widePage()
		tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, width, 900)
		tt.Frame()
		tt.Frame()
		for _, mode := range Modes {
			if !tt.HasText(mode.Title()) {
				t.Fatal(width, "missing difficulty", mode.Title(), tt.Texts())
			}
		}
		read, okRead := tt.Find(zh.CardsRead)
		exit, okExit := tt.Find(zh.CardsExitShortcut)
		if !okRead || !okExit {
			t.Fatal(width, "missing shortcut hints", tt.Texts())
		}
		twoRows := exit.Y > read.Y+read.H/2
		if twoRows != (float32(width) < narrowWidth) {
			t.Fatal(width, "shortcut rows", read, exit)
		}
		m.Start(ModeWord)
		tt.Frame()
		tt.Frame()
		for _, label := range []string{zh.CardsRead, zh.CardsNext} {
			b, ok := tt.AccessByRole(ui.RoleButton, label)
			if !ok || b.Bounds.X < 0 || b.Bounds.X+b.Bounds.W > float32(width) {
				t.Fatal(width, label, b, ok)
			}
		}
	}
}
