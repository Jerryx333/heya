package english

import (
	"os"
	"testing"
)

func TestBundledRewardSoundsDecode(t *testing.T) {
	var s sounds
	s.load()
	for n := 1; n <= 6; n++ {
		if note := s.notes[n]; note == nil || note.Duration() <= 0 {
			t.Errorf("combo note %d did not decode to non-empty audio", n)
		}
	}
	if s.chime == nil || s.chime.Duration() <= 0 {
		t.Error("milestone chime did not decode to non-empty audio")
	}
}

func TestMissingRecordedSoundsAreSilent(t *testing.T) {
	var s sounds
	if s.Load("eg-oreo") != nil {
		t.Fatal("missing mechanical pack loaded")
	}
	var missing sounds
	missing.loadRewards(os.DirFS(t.TempDir()))
	for n := 1; n <= 6; n++ {
		if missing.notes[n] != nil {
			t.Fatalf("missing combo note %d loaded", n)
		}
	}
	if missing.chime != nil {
		t.Fatal("recorded milestone chime loaded")
	}
	if s.click == nil || s.bonk == nil {
		t.Fatal("built-in synthesized sounds are unavailable")
	}
	if _, err := decodeMono([]byte("RIFF not a sound"), 44100); err == nil {
		t.Fatal("invalid audio decoded")
	}
}
