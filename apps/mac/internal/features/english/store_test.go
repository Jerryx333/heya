package english

import (
	"encoding/json"
	"errors"
	"github.com/egoist/mygo/ui"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

const storeFixture = `{"courses":[{"id":"daily","title":"日常英语入门","description":"从日常问候开始，一句句开口。","version":1,"lessons":6,"sentences":120,"size":240000,"installed":0,"update":false},{"id":"travel","title":"旅行英语","description":"出门旅行时用得上的表达。","version":2,"lessons":12,"sentences":240,"size":620000,"installed":1,"update":true},{"id":"work","title":"工作英语","description":"在工作中清楚表达自己的想法。","version":1,"lessons":8,"sentences":160,"size":410000,"installed":1,"update":false}]}`

func TestStoreActionsRetryConfirmationAndEmpty(t *testing.T) {
	fail := true
	f := &fake{answer: func(method, path string, body []byte) ([]byte, error) {
		switch path {
		case "/api/store":
			return []byte(storeFixture), nil
		case "/api/packs":
			return []byte(`{"courses":[{"id":"other","title":"Other","lessons":[{"pack":"remaining","count":5}]}],"packs":[],"current":"gone"}`), nil
		case "/api/store/install":
			if fail {
				return nil, errors.New("private error")
			}
		}
		return []byte(`{"ok":true}`), nil
	}}
	m := quiet(f, nil)
	p := &page{m: m}
	p.openStore()
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Children(func() { p.storePanel(c, buildColors()) }) }, 420, 1100)
	tt.Frame()
	tt.Frame()
	for _, label := range []string{zh.StoreDownload, zh.StoreUpdate} {
		if !tt.HasText(label) {
			t.Fatal(label, tt.Texts())
		}
	}
	openCourseActions(t, tt, "工作英语")
	if !tt.HasText(zh.StoreRemove) {
		t.Fatal(zh.StoreRemove, tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	tt.Click(zh.StoreDownload)
	tt.Frame()
	if m.Store.FailedID != "daily" || !tt.HasText(zh.StoreFailed) {
		t.Fatal(m.Store, tt.Texts())
	}
	fail = false
	tt.Click(zh.CardsRetry)
	tt.Frame()
	if m.Store.FailedID != "" || m.Settings.Source != "remaining" {
		t.Fatal(m.Store, m.Settings.Source)
	}
	m.Store.Courses = m.Store.Courses[2:]
	tt.Frame()
	openCourseActions(t, tt, "工作英语")
	clickEnglish(t, tt, zh.StoreRemove)
	if p.storeRemove != "work" || !tt.HasText(zh.StoreConfirm) || len(posted(f, "/api/store/remove")) != 0 {
		t.Fatal("missing confirmation")
	}
	tt.Click(zh.StoreCancel)
	tt.Frame()
	if p.storeRemove != "" || len(posted(f, "/api/store/remove")) != 0 {
		t.Fatal("cancel deleted")
	}
	openCourseActions(t, tt, "工作英语")
	clickEnglish(t, tt, zh.StoreRemove)
	tt.Frame()
	tt.Click(zh.StoreRemove)
	tt.Frame()
	if len(posted(f, "/api/store/remove")) != 1 {
		t.Fatal("delete not sent")
	}
	m.applyCatalog(Catalog{}, false)
	empty := ui.NewTester(func(c *ui.Context) { p.entry(c, buildColors()) }, 420, 900)
	empty.Frame()
	empty.Frame()
	if !empty.HasText(zh.StoreEmpty) || !empty.HasText(zh.StoreChoose) {
		t.Fatal(empty.Texts())
	}
	p.storeOpen = false
	empty.Click(zh.StoreChoose)
	empty.Frame()
	if !p.storeOpen {
		t.Fatal("empty entry did not open store")
	}
}
func TestStoreRefreshFailureDoesNotRepeatMutation(t *testing.T) {
	broken := true
	f := &fake{answer: func(method, path string, body []byte) ([]byte, error) {
		if path == "/api/packs" {
			if broken {
				return nil, errors.New("offline")
			}
			return []byte(`{"courses":[],"packs":[]}`), nil
		}
		if path == "/api/store" {
			return []byte(storeFixture), nil
		}
		return []byte(`{"ok":true}`), nil
	}}
	m := quiet(f, nil)
	m.StoreChange("daily", "remove")
	if !m.Store.NeedsCatalog {
		t.Fatal(m.Store)
	}
	broken = false
	m.StoreChange("daily", "remove")
	if m.Store.NeedsCatalog || len(posted(f, "/api/store/remove")) != 1 {
		t.Fatal(m.Store, f.calls)
	}
}
func TestStoreShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	m, p, col := widePage()
	var answer struct{ Courses []StoreCourse }
	_ = json.Unmarshal([]byte(storeFixture), &answer)
	m.Store.Courses = answer.Courses
	for _, name := range []string{"english-store.png", "english-empty.png"} {
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Column(c).Fill().Background(col.Ground).Children(func() {
				if name == "english-store.png" {
					p.storePanel(c, col)
				} else {
					m.applyCatalog(Catalog{}, false)
					p.entry(c, col)
				}
			})
		}, 420, 900)
		tt.Frame()
		tt.Frame()
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		err = png.Encode(f, tt.Image())
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		if name == "english-store.png" {
			openCourseActions(t, tt, "工作英语")
			shot(t, tt, "english-store-menu.png")
		}
	}
}

func TestMoreCoursesIsLastAndBusyIsVisible(t *testing.T) {
	m := quiet(&fake{answer: func(method, path string, body []byte) ([]byte, error) { return []byte(storeFixture), nil }}, nil)
	var catalog Catalog
	_ = json.Unmarshal([]byte(courseCatalog), &catalog)
	m.applyCatalog(catalog, true)
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, buildColors()) }, 420, 900)
	tt.Frame()
	tt.Frame()
	picker, ok := tt.AccessByRole(ui.RolePopUpButton, zh.CardsSource)
	if !ok {
		t.Fatal("missing course menu")
	}
	r := picker.Bounds
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	tt.Frame()
	more, ok := tt.Find(zh.StoreMore)
	if !ok {
		t.Fatal(tt.Texts())
	}
	own, ok := tt.Find(zh.CardsOwn)
	if !ok || more.Y <= own.Y {
		t.Fatal("more courses must be last")
	}
	tt.Click(zh.StoreMore)
	tt.Frame()
	if !p.storeOpen {
		t.Fatal("menu did not open store")
	}
	englishLocale(t)
	m.Store.Busy = "daily"
	busy := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Children(func() { p.storePanel(c, buildColors()) }) }, 420, 1100)
	busy.Frame()
	busy.Frame()
	// Other courses display their actions while a download is in flight.
	for _, label := range []string{en.StoreTitle, en.StoreBusy, en.StoreUpdate} {
		if !busy.HasText(label) {
			t.Fatal(label, busy.Texts())
		}
	}
	m.Store.Busy = ""
	busy.Frame()
	openCourseActions(t, busy, "工作英语")
	if !busy.HasText(en.StoreRemove) {
		t.Fatal(en.StoreRemove, busy.Texts())
	}
}

func TestStoreRequestsDoNotOccupyPracticeQueue(t *testing.T) {
	for _, action := range []string{"load", "install", "remove"} {
		t.Run(action, func(t *testing.T) {
			m := quiet(serve(""), nil)
			var runs []func()
			m.fc.Run = func(fn func()) { runs = append(runs, fn) }
			if action == "load" {
				m.LoadStore()
			} else {
				m.StoreChange("daily", action)
			}
			m.Start(ModeWord)
			if len(runs) != 2 {
				t.Fatalf("store blocked practice: %d independent jobs", len(runs))
			}
			runs[1]()
			if m.Phase != Typing {
				t.Fatalf("practice did not start: %v", m.Phase)
			}
		})
	}
}

func TestStoreMutationFailureRefreshesList(t *testing.T) {
	for _, action := range []string{"install", "remove"} {
		t.Run(action, func(t *testing.T) {
			reads := 0
			m := quiet(&fake{answer: func(method, path string, body []byte) ([]byte, error) {
				if path == "/api/store" {
					reads++
					return []byte(storeFixture), nil
				}
				return nil, errors.New("offline")
			}}, nil)
			m.StoreChange("daily", action)
			if reads != 1 || len(m.Store.Courses) != 3 || m.Store.FailedID != "daily" {
				t.Fatal("failure must refresh list and retain retry", reads, m.Store)
			}
		})
	}
}

func TestStoreRemovalPersistsFallback(t *testing.T) {
	for i, catalog := range []string{
		`{"courses":[{"id":"left","lessons":[{"pack":"first"},{"pack":"second"}]}],"packs":[],"current":"second"}`,
		`{"courses":[],"packs":[{"id":"own"}],"current":null}`,
		`{"courses":[],"packs":[],"current":null}`,
	} {
		m := quiet(&fake{answer: func(method, path string, body []byte) ([]byte, error) {
			if path == "/api/packs" {
				return []byte(catalog), nil
			}
			if path == "/api/store" {
				return []byte(storeFixture), nil
			}
			return []byte(`{"ok":true}`), nil
		}}, nil)
		file := filepath.Join(t.TempDir(), "settings.json")
		m.UseSettings(file)
		s := m.Settings
		s.Source = "gone"
		m.SetSettings(s)
		m.StoreChange("daily", "remove")
		if want := []string{"second", "own", ""}[i]; m.Settings.Source != want {
			t.Fatalf("fallback=%q want=%q", m.Settings.Source, want)
		}
		if got := LoadSettings(file).Source; got != m.Settings.Source || got == "gone" {
			t.Fatalf("fallback not persisted: disk=%q model=%q", got, m.Settings.Source)
		}
	}
}

func TestStoreEmptyGuideRequiresSuccessfulCatalog(t *testing.T) {
	broken := true
	m := quiet(&fake{answer: func(method, path string, body []byte) ([]byte, error) {
		if path == "/api/packs" && broken {
			return nil, errors.New("offline")
		}
		return []byte(`{"version":1,"courses":[],"packs":[]}`), nil
	}}, nil)
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, buildColors()) }, 420, 900)
	check := func(want bool) {
		t.Helper()
		tt.Frame()
		tt.Frame()
		if tt.HasText(zh.StoreChoose) != want {
			t.Fatalf("empty guidance must be %v", want)
		}
	}
	check(false)
	m.LoadEntry()
	check(false)
	broken = false
	m.LoadEntry()
	check(true)
	broken = true
	m.LoadEntry()
	check(false)
}
