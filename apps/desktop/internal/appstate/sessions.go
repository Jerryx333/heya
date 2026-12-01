package appstate

import (
	"context"
	"errors"
	"slices"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type TerminalView struct {
	ID string
	// The session's conversation, read every few seconds while it is open
	// MessagesLoaded is false until the
	// first answer; MessagesUnavailable is why there is none to show:
	// no-transcript, unreadable, local-only, or a connection failure.
	Messages            []heyaapi.SessionMessage
	MessagesLoaded      bool
	MessagesUnavailable string
}

func (s *State) RefreshSessions(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	asked := s.now().UnixMilli()
	list, err := api.Sessions(ctx)
	if ctx.Err() != nil {
		return
	}
	s.applySessions(list, err, asked)
}

// applySessions takes a list read at asked (Unix ms), or pushed in a
// sessions frame, or why reading it failed.
func (s *State) applySessions(list heyaapi.SessionsResponse, err error, asked int64) {
	s.mu.Lock()
	var finished []heyaapi.OwnerSession
	same := false
	if err != nil {
		failed := s.loadErrorLocked("sessions", s.sessionsErr, err)
		same = s.sessionsErr == failed
		s.sessionsErr = failed
	} else {
		if s.sessionsLoaded {
			finished = newlyDone(s.ownerSessions, list.Sessions, s.sessionsAt)
		}
		same = s.sessionsLoaded && s.sessionsErr == "" &&
			slices.Equal(s.ownerSessions, list.Sessions) && slices.Equal(s.unreachable, list.Unreachable)
		if open := s.terminal.ID; open != "" && sessionTurn(s.ownerSessions, open) != sessionTurn(list.Sessions, open) {
			s.nudgeLocked()
		}
		s.sessionsAt = asked
		s.ownerSessions = append([]heyaapi.OwnerSession(nil), list.Sessions...)
		s.unreachable = append([]string(nil), list.Unreachable...)
		s.sessionsLoaded, s.sessionsErr = true, ""
	}
	s.mu.Unlock()
	// Most lists are the last one again: no redraw for them.
	if !same {
		s.changed()
	}
	if s.deps.NotifyDone != nil {
		for _, session := range finished {
			s.deps.NotifyDone(session)
		}
	}
}

// newlyDone is what finished a turn between two lists: done and unseen now,
// and not done at that same moment before.
// One not listed before counts only if it finished after that list was
// asked for, so a Mac that answers again brings back no old turns.
func newlyDone(before, after []heyaapi.OwnerSession, beforeAt int64) []heyaapi.OwnerSession {
	listed := map[string]heyaapi.OwnerSession{}
	for _, session := range before {
		listed[session.ID] = session
	}
	var finished []heyaapi.OwnerSession
	for _, session := range after {
		if session.State != "done" || session.Seen {
			continue
		}
		old, ok := listed[session.ID]
		if ok && (old.State != "done" || old.Since != session.Since) || !ok && session.Since >= beforeAt {
			finished = append(finished, session)
		}
	}
	return finished
}
func (s *State) MarkSessionSeen(ctx context.Context, session heyaapi.OwnerSession) {
	if session.State != "done" {
		return
	}
	api := s.currentAPI()
	if api == nil {
		return
	}
	if api.MarkSessionSeen(ctx, session.ID, session.Since) != nil {
		return
	}
	s.mu.Lock()
	next := append([]heyaapi.OwnerSession(nil), s.ownerSessions...)
	for i := range next {
		if next[i].ID == session.ID && next[i].Since == session.Since {
			next[i].Seen = true
		}
	}
	s.ownerSessions = next
	s.mu.Unlock()
	s.changed()
}

// ShowTerminal cancels the previous conversation reader.
func (s *State) ShowTerminal(id string) {
	s.mu.Lock()
	if s.terminal.ID == id {
		s.mu.Unlock()
		return
	}
	s.startReader(id, false)
}

// reopenTerminal starts reading the open session again, keeping what it shows.
func (s *State) reopenTerminal(id string) {
	s.mu.Lock()
	if s.terminal.ID != id {
		s.mu.Unlock()
		return
	}
	s.startReader(id, true)
}

// startReader is called with s.mu held and releases it; keep leaves what the
// page already shows in place.
func (s *State) startReader(id string, keep bool) {
	if s.terminalCancel != nil {
		s.terminalCancel()
	}
	s.terminalGeneration++
	generation := s.terminalGeneration
	if !keep {
		s.terminal = TerminalView{ID: id}
	}
	base := s.base
	if base == nil {
		base = context.Background()
	}
	ctx, cancel := context.WithCancel(base)
	s.terminalCancel = cancel
	s.mu.Unlock()
	if id == "" {
		return
	}
	go s.readMessages(ctx, generation, id)
}

// readMessages polls the open session's conversation until it is closed. A
// 403 local-only (this heya does not serve it here) ends the polling, as
// does a 404, a session heya no longer knows: asked again, it stayed one for
// a quarter of an hour (heya.log).
//
// Each read sends the ETag of the conversation it holds: while the daemon
// answers 304 nothing changes here and nothing is drawn again. A
// failed read, or a new event stream (a reconnect), reads it whole again.
func (s *State) readMessages(ctx context.Context, generation uint64, id string) {
	interval := s.deps.MessagesInterval
	if interval <= 0 {
		// The daemon answers from its cache while the file is unchanged.
		interval = time.Second
	}
	etag, epoch := "", uint64(0)
	for {
		api := s.currentAPI()
		if api == nil {
			return
		}
		nudge := s.nudged()
		s.mu.Lock()
		if epoch != s.streamEpoch {
			etag, epoch = "", s.streamEpoch
		}
		s.mu.Unlock()
		list, err := api.SessionMessages(ctx, id, etag)
		if ctx.Err() != nil {
			return
		}
		etag = list.ETag
		if err != nil {
			etag = ""
		}
		var failure *heyaapi.Error
		final := errors.As(err, &failure) && (failure.Status == 403 || failure.Status == 404)
		s.mu.Lock()
		if generation != s.terminalGeneration {
			s.mu.Unlock()
			return
		}
		if err == nil && list.NotModified {
			s.mu.Unlock()
			if !s.pace(ctx, id, interval, nudge) {
				return
			}
			continue
		}
		before := s.terminal
		s.terminal.MessagesLoaded = true
		switch {
		case final && failure.Status == 403:
			s.terminal.MessagesUnavailable = "local-only"
		case err != nil:
			s.terminal.MessagesUnavailable = describe(err) // the last ones read stay
		default:
			s.terminal.Messages = list.Messages
			s.terminal.MessagesUnavailable = list.Unavailable
		}
		same := before.MessagesLoaded && before.MessagesUnavailable == s.terminal.MessagesUnavailable &&
			slices.Equal(before.Messages, s.terminal.Messages)
		s.mu.Unlock()
		if !same {
			s.changed()
		}
		if final || !s.pace(ctx, id, interval, nudge) {
			return
		}
	}
}

const (
	doneSlower = 5
	backSlower = 3
)

// pace waits before the open session's next read. A nudge (the session
// changed in the list, the owner acted, the App came to the front) ends
// the wait at once; nudge is taken before the read, so one that came
// during it is not lost.
func (s *State) pace(ctx context.Context, id string, interval time.Duration, nudge <-chan struct{}) bool {
	s.mu.Lock()
	if sessionTurn(s.ownerSessions, id).state == "done" {
		interval *= doneSlower
	}
	if s.back {
		interval *= backSlower
	}
	s.mu.Unlock()
	timer := time.NewTimer(interval)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
	case <-nudge:
	}
	return ctx.Err() == nil
}

// SetFront tells the state whether the App is the one in front. Coming to
// the front reads the open session again at once.
func (s *State) SetFront(front bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.back == !front {
		return
	}
	s.back = !front
	if front {
		s.nudgeLocked()
	}
}

// nudged is the channel the next nudge closes.
func (s *State) nudged() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.nudge == nil {
		s.nudge = make(chan struct{})
	}
	return s.nudge
}

func (s *State) nudgeLocked() {
	if s.nudge != nil {
		close(s.nudge)
	}
	s.nudge = make(chan struct{})
}

// turn is what of a listed session decides how often it is read.
type turn struct {
	state string
	since int64
}

func sessionTurn(sessions []heyaapi.OwnerSession, id string) turn {
	for _, session := range sessions {
		if session.ID == id {
			return turn{session.State, session.Since}
		}
	}
	return turn{}
}

func (s *State) pollSessions(ctx context.Context) {
	interval := s.deps.SessionsInterval
	if interval <= 0 {
		interval = 15 * time.Second
	}
	for {
		if ctx.Err() != nil {
			return
		}
		if s.online() {
			// A heya that pushes these lists  needs no polling for them.
			s.mu.Lock()
			sessions, seats := !s.sessionsPushed, !s.seatsPushed
			s.mu.Unlock()
			if sessions {
				s.RefreshSessions(ctx)
			}
			if seats {
				s.RefreshSeatStatus(ctx)
			}
		}
		if !sleep(ctx, interval) {
			return
		}
	}
}
