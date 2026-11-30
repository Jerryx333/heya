package english

import (
	"github.com/egoist/mygo/ui"
	"reflect"
	"testing"
	"time"
)

func TestApostropheSlots(t *testing.T) {
	s := NewSlots("It's fine")
	if s.Answer[0] != "it's" || runes(s.Answer[0]) != 4 {
		t.Fatalf("It's must have four characters: %q", s.Answer)
	}
	for _, r := range "it’s" {
		s.Type(r)
	}
	if s.Inputs[0] != "it's" || s.Active != 1 {
		t.Fatalf("curved apostrophe must be typed: %+v", s)
	}
}

func TestApostropheNormalization(t *testing.T) {
	for _, quote := range "'’‘‛′＇ʼ" {
		for _, pair := range [][2]string{{"It" + string(quote) + "s", "it's"}, {"boys" + string(quote), "boys"}, {string(quote) + "cause", "cause"}, {"1" + string(quote) + "2", "1'2"}} {
			if got := Normalize(pair[0]); got != pair[1] {
				t.Errorf("Normalize(%q) = %q, want %q", pair[0], got, pair[1])
			}
		}
		s := NewSlots("It's fine")
		for _, r := range "it" + string(quote) + "s" {
			s.Type(r)
		}
		if s.Inputs[0] != "it's" || s.Active != 1 {
			t.Fatalf("quote %q: %+v", quote, s)
		}
	}
	for _, pair := range [][2]string{{"o'clock", "o'clock"}, {"re-cut", "recut"}, {"a''b", "ab"}, {"a'-b", "ab"}, {"OK!", "ok"}} {
		if got := Normalize(pair[0]); got != pair[1] {
			t.Errorf("Normalize(%q) = %q", pair[0], got)
		}
	}
}

func TestOmittedApostrophes(t *testing.T) {
	for _, typed := range []string{"its", "it's"} {
		s := NewSlots("It's fine")
		for _, r := range typed {
			s.Type(r)
		}
		if s.Active != 1 || s.Inputs[0] != typed || s.Done() || len(s.Wrong) != 0 {
			t.Fatalf("premature check/reveal: %+v", s)
		}
		for _, r := range "fine" {
			s.Type(r)
		}
		if !s.Done() || s.Inputs[0] != "it's" || s.Fails != 0 {
			t.Fatalf("not completed/corrected: %+v", s)
		}
	}
	for _, sentence := range []string{"It's", "go don't", "go o'clock"} {
		s := NewSlots(sentence)
		for _, w := range s.Answer {
			for _, r := range comparisonAnswer("", w) {
				s.Type(r)
			}
		}
		if !s.Done() || !reflect.DeepEqual(s.Inputs, s.Answer) {
			t.Fatalf("last omitted apostrophe stuck: %+v", s)
		}
	}
	// nextToType must skip an already full word even though its quote was omitted.
	s := NewSlots("It's good now")
	for _, r := range "its" {
		s.Type(r)
	}
	s.Space()
	s.Space()
	for _, r := range "now" {
		s.Type(r)
	}
	if s.Active != 1 {
		t.Fatalf("returned to full omitted word: %+v", s)
	}
	for _, r := range "good" {
		s.Type(r)
	}
	if !s.Done() {
		t.Fatal(s)
	}
}

func TestMisplacedApostrophesAndFeedback(t *testing.T) {
	for _, typed := range []string{"its'", "i'ts"} {
		if wordRight(typed, "it's") {
			t.Fatal("misplaced quote accepted", typed)
		}
	}
	// Typed out of place, the word is wrong.
	s0 := NewSlots("It's fine")
	for _, r := range "i'tsfine" {
		s0.Type(r)
	}
	s0.Submit()
	s0.Submit()
	if s0.Done() || !s0.Wrong[0] || s0.Wrong[1] || !s0.ShowsAnswer() {
		t.Fatalf("misplaced quote accepted: %+v", s0)
	}
	s := NewSlots("It's fine")
	for _, r := range "itsxxxx" {
		s.Type(r)
	}
	s.Submit()
	s.Submit()
	if s.Wrong[0] || !s.Wrong[1] || s.Inputs[0] != "its" || !s.ShowsAnswer() {
		t.Fatal(s)
	}
	if comparisonAnswer("dons", "don't") != "dont" || comparisonAnswer("do'nt", "don't") != "don't" {
		t.Fatal("feedback alignment")
	}
	for _, r := range "fine" {
		s.Type(r)
	}
	if !s.Done() || s.Inputs[0] != "it's" {
		t.Fatal(s)
	}
	if wordRight("it's", "its") {
		t.Fatal("tolerance must be one-way")
	}
}

// A word typed without its apostrophe is full: going back to it, a key (the
// apostrophe too) doesn't go in, so a right word can't be spoiled.
func TestOmittedApostropheWordTakesNoMore(t *testing.T) {
	s := NewSlots("It's good now")
	for _, r := range "its" {
		s.Type(r)
	}
	s.Select(0)
	s.Type('\'')
	s.Type('x')
	if s.Inputs[0] != "its" {
		t.Fatal(s)
	}
	s.Select(1)
	for _, r := range "goodnow" {
		s.Type(r)
	}
	if !s.Done() || s.Fails != 0 || !reflect.DeepEqual(s.Inputs, s.Answer) {
		t.Fatal(s)
	}
}

// Some of a word's apostrophes left out: it's wrong, but full, so the cursor
// goes on and the screen gets checked.
func TestSomeApostrophesLeftOut(t *testing.T) {
	s := NewSlots("rock'n'roll now")
	for _, r := range "rock'nroll" {
		s.Type(r)
	}
	if s.Active != 1 {
		t.Fatal(s)
	}
	for _, r := range "now" {
		s.Type(r)
	}
	if s.Done() || !s.Wrong[0] || s.Fails != 1 || s.Active != 0 {
		t.Fatal(s)
	}
	for _, r := range "rocknroll" {
		s.Type(r)
	}
	if !s.Done() || s.Inputs[0] != "rock'n'roll" {
		t.Fatal(s)
	}
	// Apostrophes typed past the word's length fill the slot too.
	s = NewSlots("It's ok")
	for _, r := range "it''" {
		s.Type(r)
	}
	if s.Active != 1 {
		t.Fatal(s)
	}
}

func TestApostrophePageKeys(t *testing.T) {
	m := quiet(serve(`{}`), time.Now)
	m.Start(ModeSentence)
	m.Slots = NewSlots("It's fine")
	p := &page{m: m}
	for _, key := range []ui.Key{ui.KeyI, ui.KeyT, ui.KeyQuote, ui.KeyS} {
		if !p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: key}) {
			t.Fatal("key not handled", key)
		}
	}
	if m.Slots.Inputs[0] != "it's" || m.Slots.Active != 1 {
		t.Fatal(m.Slots)
	}
	m.Slots = NewSlots("It's fine")
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyI})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyT})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyQuote, Mods: ui.Super})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyQuote, Mods: ui.Shift})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyComma})
	if m.Slots.Inputs[0] != "it" {
		t.Fatal("shortcut or other punctuation typed", m.Slots)
	}
	p.input(ui.InputEvent{Kind: ui.InputText, Text: "’"})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyS})
	if m.Slots.Inputs[0] != "it's" {
		t.Fatal(m.Slots)
	}
	// A browser sends one press of the key as both a key and text: typed once.
	m.Slots = NewSlots("It's fine")
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyI})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyT})
	p.input(ui.InputEvent{Kind: ui.InputKeyDown, Key: ui.KeyQuote})
	p.input(ui.InputEvent{Kind: ui.InputText, Text: "'"})
	if m.Slots.Inputs[0] != "it'" {
		t.Fatal(m.Slots)
	}
	m.Hidden()
}
