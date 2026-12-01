package appstate

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// A few seconds without heya are not news: a daemon restart, or a daemon
// slow under load, drops the link for a moment. Until quietFor has passed since
// the link dropped, the snapshot still says Connected and leaves out the
// "can't reach heya" of what Heya read on its own (the open task, the history,
// the sessions); the stream retries meanwhile, and once it is back the frames
// it sends read the open task again. Past quietFor the drop shows as before:
// Reconnecting, and those errors. What the owner clicked still says it failed.
const quietFor = 15 * time.Second

type quietState struct {
	// lostAt: when a link that was up dropped; zero while up, or before the first.
	lostAt time.Time
	// quietEnd redraws when quietFor ends, so the drop shows without another change.
	quietEnd *time.Timer
	// loadFailedAt: per read ("task", "history", "sessions"), when it first failed for
	// want of heya and has not worked since: before the stream noticed the drop, or with
	// the stream up while heya is slow under load. A failure again does not move it.
	loadFailedAt map[string]time.Time
}

func (s *State) quietWindow() time.Duration {
	if s.deps.QuietFor > 0 {
		return s.deps.QuietFor
	}
	return quietFor
}

func (s *State) setConnection(connection Connection, note string) {
	s.setLoopConnection(nil, connection, note)
}

// setLoopConnection is setConnection for the connection loop that ctx runs: once that loop is cancelled (a pairing
// that failed tore it down, a new loop replaced it) a late answer it was still waiting on writes nothing. Checked
// under s.mu, the lock its canceller holds: before, a pairing that failed went back to 「等确认」 when the loop's
// last Me() came back after the cleanup (TestAutoPairFailureDeletesPendingCredentials failed ~7% of runs).
func (s *State) setLoopConnection(ctx context.Context, connection Connection, note string) {
	s.mu.Lock()
	if ctx != nil && ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	changed := s.connection != connection || s.note != note
	moved := s.connection != connection
	switch {
	case connection == Reconnecting && s.lostAt.IsZero() && s.connection == Connected:
		s.lostAt = s.now()
		s.quietEnd = time.AfterFunc(s.quietWindow(), s.changed)
	case connection != Reconnecting:
		s.lostAt = time.Time{}
		if s.quietEnd != nil {
			s.quietEnd.Stop()
			s.quietEnd = nil
		}
	}
	if connection == Incompatible {
		s.apiIncompatible = true
	}
	s.connection, s.note = connection, note
	s.mu.Unlock()
	if moved {
		s.deps.Log.Info("connection", "state", connection.Label(), "note", note)
	}
	if changed {
		s.changed()
	}
}

// quietLocked: the link dropped less than quietFor ago. s.mu is held.
func (s *State) quietLocked() bool {
	return s.connection == Reconnecting && !s.lostAt.IsZero() && s.now().Sub(s.lostAt) < s.quietWindow()
}

// loadQuietLocked: the snapshot leaves out the read key's failure for want of heya: in a
// quiet drop, or online less than quietFor after it first failed. s.mu is held.
func (s *State) loadQuietLocked(quiet bool, key string) bool {
	at, failed := s.loadFailedAt[key]
	return quiet || s.connection == Connected && failed && s.now().Sub(at) < s.quietWindow()
}

// online is the link as Heya's own reads see it (not the quiet snapshot).
func (s *State) online() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.connection.Online()
}

// loadError keeps a failure of a read Heya made on its own, which a quiet drop leaves out.
func loadError(err error) string { return keepError("load", err) }

// loadErrorLocked is loadError for the read key, whose last result was current: it notes
// when the read first failed for want of heya, and keeps that time while it goes on
// failing (current says so); a read that worked cleared current. s.mu is held.
func (s *State) loadErrorLocked(key, current string, err error) string {
	value := loadError(err)
	if unreachableLoad(value) && !unreachableLoad(current) {
		if s.loadFailedAt == nil {
			s.loadFailedAt = map[string]time.Time{}
		}
		s.loadFailedAt[key] = s.now()
		time.AfterFunc(s.quietWindow(), s.changed)
	}
	return value
}

// unreachableLoad: a loadError that failed for want of a link, or of a daemon ready to answer.
func unreachableLoad(value string) bool {
	if !strings.HasPrefix(value, "\x00error:") {
		return false
	}
	var ref struct {
		Kind, Code string
		Status     int
	}
	// 503: a daemon just started answers "starting" until it is ready.
	return json.Unmarshal([]byte(strings.TrimPrefix(value, "\x00error:")), &ref) == nil && ref.Kind == "load" && (ref.Code == "transport" || ref.Status == 503 && ref.Code == "starting")
}

// quieted is the read key's last result as the snapshot shows it. s.mu is held.
func (s *State) quieted(quiet bool, key, value string) string {
	if unreachableLoad(value) && s.loadQuietLocked(quiet, key) {
		return ""
	}
	return value
}
