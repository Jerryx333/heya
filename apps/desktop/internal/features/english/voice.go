package english

import (
	"context"
	"errors"
	"net/url"
	"sync"
	"time"
)

// voice reads the words out in Ava (Premium), the board's voice:
// english-learn makes it with say at the chosen pace and keeps it
// (GET /api/audio, through heya as every call of a feature); the page plays
// it with afplay from a file of its own, kept for the page's life. Reading
// stops the moment the words change: each Say or Stop starts a new session,
// and what an older one fetched late is dropped (example.invalid's playSessionId).
type voice struct {
	get func(ctx context.Context, path string) ([]byte, error)
	// play reads one file out and returns when it is done or killed;
	// afplay, or a stand-in in tests.
	play func(ctx context.Context, file string) error

	mu       sync.Mutex
	session  int
	cancel   context.CancelFunc
	reading  bool
	failed   bool
	files    map[string]string // the audio path → its file here (a blob URL in a browser)
	dir      string
	selected string // installed voice scopes the local audio cache
}

func (v *voice) useVoice(name string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.selected == name {
		return
	}
	v.selected = name
	v.files = map[string]string{}
	// A reading/preload started before the change must not play stale audio.
	v.session++
	if v.cancel != nil {
		v.cancel()
		v.cancel = nil
	}
	v.reading = false
}

func audioPath(text, rate string) string {
	return "/api/audio?text=" + url.QueryEscape(text) + "&rate=" + rate
}

// Reading says something is being read now.
func (v *voice) Reading() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.reading
}

// Failed says the last reading couldn't get its audio from the Mac.
func (v *voice) Failed() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.failed
}

// Say reads text times times, 0.8 s apart, and blocks until done or
// stopped: call it off the main thread. It reports whether it read to the end.
func (v *voice) Say(text, rate string, times int) bool {
	ctx, mine := v.begin()
	defer v.end(mine)
	file, err := v.file(ctx, text, rate)
	v.mu.Lock()
	switch {
	case v.session != mine:
		// A newer reading took over: what this one met says nothing about the page.
	case err == nil:
		v.failed = false
	case ctx.Err() == nil && !errors.Is(err, context.Canceled):
		// Only a real request error counts; being stopped is not the Mac failing.
		v.failed = true
	}
	v.mu.Unlock()
	if err != nil {
		return false
	}
	for n := range max(1, times) {
		if n > 0 {
			select {
			case <-ctx.Done():
				return false
			case <-time.After(800 * time.Millisecond):
			}
		}
		if ctx.Err() != nil || v.play(ctx, file) != nil && ctx.Err() != nil {
			return false
		}
	}
	return ctx.Err() == nil
}

// Preload fetches it ahead, so its screen reads at once.
func (v *voice) Preload(text, rate string) {
	go func() { _, _ = v.file(context.Background(), text, rate) }()
}

// Stop ends what is being read, if anything.
func (v *voice) Stop() {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.session++
	if v.cancel != nil {
		v.cancel()
		v.cancel = nil
	}
	v.reading = false
}

func (v *voice) begin() (context.Context, int) {
	v.Stop()
	ctx, cancel := context.WithCancel(context.Background())
	v.mu.Lock()
	defer v.mu.Unlock()
	v.cancel, v.reading = cancel, true
	return ctx, v.session
}

func (v *voice) end(mine int) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.session == mine {
		v.reading = false
		if v.cancel != nil {
			v.cancel()
			v.cancel = nil
		}
	}
}
