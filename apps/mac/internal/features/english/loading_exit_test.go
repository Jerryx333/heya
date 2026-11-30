package english

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// A round request that never came back (or a slow daemon) used to trap the
// English page on 读取中… with no way out. Task: the loading screen has a
// 回到首页 button, Esc and a re-Show go home, and a late answer to a discarded
// round cannot pull the page back into practice.

func loadingPage(m *Model) *page { return &page{m: m} }

// The loading screen offers 回到首页, and clicking it returns to the entry.
func TestLoadingHasBackHomeButton(tb *testing.T) {
	m := quiet(serve(""), nil)
	m.Phase = Loading
	p := loadingPage(m)
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, buildColors()) }, 420, 700)
	tt.Frame()
	if !tt.HasText(t().PageBackHome) {
		tb.Fatal("no 回到首页 button on the loading screen", tt.Texts())
	}
	if err := tt.Click(t().PageBackHome); err != nil {
		tb.Fatal(err)
	}
	if m.Phase != Entry {
		tb.Fatalf("click left phase %v, want Entry", m.Phase)
	}
}

// The entry-not-ready screen offers the same way out.
func TestEntryNotReadyHasBackHomeButton(tb *testing.T) {
	m := quiet(serve(""), nil)
	p := loadingPage(m)
	m.hold() // entry waits for its parts: not ready yet
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, buildColors()) }, 420, 700)
	tt.Frame()
	if m.EntryReady() {
		tb.Fatal("entry unexpectedly ready")
	}
	if !tt.HasText(t().PageBackHome) {
		tb.Fatal("no 回到首页 button while entry is not ready", tt.Texts())
	}
	if err := tt.Click(t().PageBackHome); err != nil {
		tb.Fatal(err)
	}
	if m.Phase != Entry {
		tb.Fatalf("click left phase %v, want Entry", m.Phase)
	}
}

// Esc while loading goes home.
func TestEscapeWhileLoadingGoesHome(tb *testing.T) {
	m := quiet(serve(""), nil)
	m.Phase = Loading
	p := loadingPage(m)
	p.escape()
	if m.Phase != Entry {
		tb.Fatalf("Esc left phase %v, want Entry", m.Phase)
	}
}

// Re-showing the page while stuck loading reloads the entry (closing and
// reopening the column is a way to get out).
func TestShownWhileLoadingReloads(tb *testing.T) {
	f := serve("")
	m := quiet(f, nil)
	m.Phase = Loading
	p := loadingPage(m)
	p.Shown()
	if m.Phase != Entry {
		tb.Fatalf("Shown left phase %v, want Entry", m.Phase)
	}
	found := false
	for _, call := range f.calls {
		if call == "GET /api/session" || call == "GET /api/packs" {
			found = true
		}
	}
	if !found {
		tb.Fatal("Shown did not reload the entry", f.calls)
	}
}

// A late answer to a round that was sent home must not pull the page back
// into practice. Start is left in flight, Home bumps the epoch, then the
// answer arrives.
func TestLateRoundDoesNotReenterPractice(tb *testing.T) {
	f := serve("")
	fc := f.context()
	var pending []func()
	fc.Update = func(fn func()) { pending = append(pending, fn) } // hold every main-thread apply
	m := NewModel(fc, nil)
	m.Settings.AutoRead = false
	m.Sound.mute.Store(true)
	m.Sound.quiet.Store(true)

	m.Start(ModeWord) // GET /api/packs done; its Update (which enqueues practice) is held
	if m.Phase != Loading {
		tb.Fatalf("Start left phase %v, want Loading", m.Phase)
	}
	if len(pending) != 1 {
		tb.Fatalf("want one held packs Update, got %d", len(pending))
	}
	// The packs answer is applied: this enqueues GET /api/practice, whose
	// Update (the one that begins the round) is held too.
	packs := pending[0]
	pending = nil
	packs()
	if len(pending) != 1 {
		tb.Fatalf("want one held practice Update, got %d", len(pending))
	}

	m.Home() // goes home, discarding the in-flight round's epoch
	if m.Phase != Entry {
		tb.Fatalf("Home left phase %v, want Entry", m.Phase)
	}
	// The practice answer arrives now: its callback must be a no-op.
	practice := pending[0]
	pending = nil
	practice()
	if m.Phase != Entry {
		tb.Fatalf("late round pulled phase to %v, want Entry", m.Phase)
	}
}
