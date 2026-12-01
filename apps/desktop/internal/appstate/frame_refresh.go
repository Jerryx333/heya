package appstate

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// busyReads is how many times a read heya refused as busy is asked again by
// itself.
const busyReads = 4

// frameRefresh is what frames asked read again: running and asked once more,
// by key, with the context the last ask came with. next is when a key may be
// read again and refused how many of its reads in a row heya refused as busy.
// asked and applied number the reads of the pending list, so one that comes
// back late is dropped.
type frameRefresh struct {
	running, again map[string]bool
	ctx            map[string]context.Context
	next           map[string]time.Time
	refused        map[string]int
	work           sync.WaitGroup
	asked, applied uint64
}

// refreshOff runs what a frame asks read again off the stream, one at a time
// for each key; frames that come while it runs ask once more, after it. Read on
// the stream, a slow heya held every frame behind the reads: from home through
// the tunnel each read took 3–6 s, so the list kept a task in Needs you after
// the owner answered it while the page, read on its own, said Running.
//
// One key is read at most once each gap, counted from when its last read
// began: the first frame after a quiet gap reads at once, the frames of a
// storm share the read after the gap. Against a heya on this Mac a read takes
// a few milliseconds, so without the gap every frame of a storm was a read:
// over a thousand a second, which heya refused as busy for every device
//. A read refused as busy is asked again by itself after 2, 4,
// then 8 gaps, busyReads times at most; the next frame asks after that.
func (s *State) refreshOff(ctx context.Context, key string, work func(context.Context) error) {
	s.mu.Lock()
	f := &s.frames
	if f.running == nil {
		f.running, f.again, f.ctx = map[string]bool{}, map[string]bool{}, map[string]context.Context{}
		f.next, f.refused = map[string]time.Time{}, map[string]int{}
	}
	// The newest ask's context: a new connection's ask outlives the old one's end.
	f.ctx[key] = ctx
	if f.running[key] {
		f.again[key] = true
		s.mu.Unlock()
		return
	}
	f.running[key] = true
	f.work.Add(1)
	s.mu.Unlock()
	go func() {
		defer f.work.Done()
		for {
			s.mu.Lock()
			wait := time.Until(f.next[key])
			s.mu.Unlock()
			if wait > 0 {
				// Not ended with the context: a newer connection's ask may come meanwhile.
				time.Sleep(wait)
			}
			s.mu.Lock()
			ctx := f.ctx[key]
			delete(f.again, key)
			if ctx.Err() != nil {
				delete(f.running, key)
				delete(f.ctx, key)
				delete(f.refused, key)
				s.mu.Unlock()
				return
			}
			s.mu.Unlock()
			began := time.Now()
			err := work(ctx)
			gap := s.deps.FrameGap
			if gap <= 0 {
				gap = time.Second
			}
			var failure *heyaapi.Error
			busy := errors.As(err, &failure) && failure.Status == http.StatusServiceUnavailable
			s.mu.Lock()
			if busy {
				f.refused[key]++
				gap <<= min(f.refused[key], 3)
			} else {
				delete(f.refused, key)
			}
			f.next[key] = began.Add(gap)
			again := f.again[key] || busy && f.refused[key] <= busyReads
			if !again {
				delete(f.running, key)
				delete(f.ctx, key)
				// The frame after the last refusal starts counting anew.
				delete(f.refused, key)
			}
			s.mu.Unlock()
			if !again {
				return
			}
		}
	}()
}

// refreshOpenTask reads the open task again, the one open when it runs.
func (s *State) refreshOpenTask(ctx context.Context) error {
	s.mu.Lock()
	open := s.taskID
	s.mu.Unlock()
	if open == 0 {
		return nil
	}
	return s.readTask(ctx, open)
}
