package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"slices"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// The 要事 page (docs/app-api.md「要事页」,) stands where the
// main chat was: what waits on the owner, today's digests and the routine
// records. It is read when the page opens, and again on the stream's event,
// pending and alerts frames once it has been opened, at most once a second.

// HighlightsView is the page's last read. Err preserves the last failure.
type HighlightsView struct {
	Ready bool
	Err   string
	Data  heyaapi.Highlights
	// Dismissing is the alert whose 知道了 is on its way; DismissErr says
	// why the last one did not go, DismissFailed which alert it was (by
	// HighlightItem.Key).
	Dismissing    string
	DismissErr    string
	DismissFailed string
	RecheckFailed bool
}

type highlightsState struct {
	HighlightsView
	seq uint64
	// watched: the page was opened, so frames read it again. window is a
	// second after a read began; again is a frame that came within it.
	watched bool
	window  bool
	again   bool
}

// highlightsGap is the least time between two reads the stream asks for.
var highlightsGap = time.Second

// highlightsAPI is what the page calls.
type highlightsAPI interface {
	Highlights(ctx context.Context) (heyaapi.Highlights, error)
	DismissHighlight(ctx context.Context, item heyaapi.HighlightItem) error
}

// OpenHighlights is the page opening: read it now, and on frames from now on.
func (s *State) OpenHighlights(ctx context.Context) {
	s.mu.Lock()
	s.highlights.watched = true
	s.mu.Unlock()
	s.RefreshHighlights(ctx)
}

// RefreshHighlights reads GET /api/highlights; only the latest read lands.
func (s *State) RefreshHighlights(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	s.mu.Lock()
	s.highlights.seq++
	seq := s.highlights.seq
	s.mu.Unlock()
	data, err := api.Highlights(ctx)
	if ctx.Err() != nil {
		return
	}
	s.mu.Lock()
	if seq != s.highlights.seq {
		s.mu.Unlock()
		return
	}
	h := &s.highlights
	switch {
	case err == nil:
		h.Data, h.Ready, h.Err = data, true, ""
	default:
		h.Err = locales.Message("highlightsReadFailed", keepError("describe", err))
	}
	s.mu.Unlock()
	s.changed()
}

func notFound(err error) bool {
	var failure *heyaapi.Error
	return errors.As(err, &failure) && failure.Status == 404
}

// highlightsStale is a frame that may change the page: read it again if it
// was opened, at once, or a second after the last read for frames that come
// meanwhile, which then make one read.
func (s *State) highlightsStale(ctx context.Context) {
	s.mu.Lock()
	h := &s.highlights
	if !h.watched {
		s.mu.Unlock()
		return
	}
	if h.window {
		h.again = true
		s.mu.Unlock()
		return
	}
	h.window = true
	if ctx == nil {
		ctx = s.base
	}
	s.mu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	go s.RefreshHighlights(ctx)
	time.AfterFunc(highlightsGap, func() {
		s.mu.Lock()
		again := s.highlights.again
		s.highlights.window, s.highlights.again = false, false
		s.mu.Unlock()
		if again && ctx.Err() == nil {
			s.highlightsStale(ctx)
		}
	})
}

// DismissHighlight is 知道了 on an alert: once heya took it, it leaves the
// list at once, not after the next read.
func (s *State) DismissHighlight(ctx context.Context, item heyaapi.HighlightItem) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	key := item.Key()
	s.mu.Lock()
	s.highlights.Dismissing, s.highlights.DismissErr, s.highlights.DismissFailed = key, "", ""
	s.mu.Unlock()
	s.changed()
	err := api.DismissHighlight(ctx, item)
	s.mu.Lock()
	h := &s.highlights
	h.Dismissing = ""
	switch {
	case err == nil || notFound(err):
		// 404: not an alert heya lists; it goes all the same.
		h.Data.Pending.Alerts = slices.DeleteFunc(slices.Clone(h.Data.Pending.Alerts), func(item heyaapi.HighlightItem) bool {
			return item.Key() == key
		})
	default:
		h.DismissErr, h.DismissFailed = locales.Message("highlightsDismissFailed", keepError("describe", err)), key
	}
	s.mu.Unlock()
	s.changed()
}

// RecheckClaudeAlert requests an immediate authentication probe.
func (s *State) RecheckClaudeAlert(ctx context.Context) {
	api, ok := s.currentAPI().(interface{ RecheckClaudeAlert(context.Context) error })
	failed := !ok || api.RecheckClaudeAlert(ctx) != nil
	s.mu.Lock()
	s.highlights.RecheckFailed = failed
	s.mu.Unlock()
	s.changed()
}
