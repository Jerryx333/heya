package english

import "testing"

func TestMissingRecordedSoundsAreSilent(t *testing.T) {
	var s sounds
	if s.Load("eg-oreo") != nil {
		t.Fatal("missing mechanical pack loaded")
	}
	for n := 1; n <= 6; n++ {
		if s.notes[n] != nil {
			t.Fatalf("recorded combo note %d loaded", n)
		}
	}
	if s.chime != nil {
		t.Fatal("recorded milestone chime loaded")
	}
	if s.click == nil || s.bonk == nil {
		t.Fatal("built-in synthesized sounds are unavailable")
	}
	if _, err := decodeMono([]byte("RIFF not a sound"), 44100); err == nil {
		t.Fatal("invalid audio decoded")
	}
}
