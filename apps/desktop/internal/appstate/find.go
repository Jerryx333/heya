package appstate

import (
	"context"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
)

// FindView is heya's answer to the ⌘K box's words: Query is what was
// asked, Busy while a newer one is on its way; Err says why it failed (an
// older heya without the route, the connection), and the box then has only
// what the App loaded.
type FindView struct {
	Query string
	Hits  []heyaapi.SearchHit
	Total int
	Busy  bool
	Err   string
	seq   int
}

// Find asks heya for query; only the latest answer lands.
func (s *State) Find(ctx context.Context, query string) {
	api := s.currentAPI()
	query = strings.TrimSpace(query)
	if api == nil || query == "" {
		return
	}
	s.mu.Lock()
	s.find.seq++
	seq := s.find.seq
	s.find.Busy = true
	s.mu.Unlock()
	s.changed()
	result, err := api.Search(ctx, query)
	s.mu.Lock()
	if seq != s.find.seq {
		s.mu.Unlock()
		return
	}
	s.find.Busy = false
	if err != nil {
		if ctx.Err() == nil {
			s.find.Query, s.find.Hits, s.find.Total, s.find.Err = query, nil, 0, describe(err)
		}
	} else {
		s.find.Query, s.find.Hits, s.find.Total, s.find.Err = query, result.Hits, result.Total, ""
	}
	s.mu.Unlock()
	s.changed()
}

// ShowTaskFrom has the next reads of task id keep its timeline from the
// entry at from on, so a search result older than the last 50 stays shown.
// Opening another task forgets it.
func (s *State) ShowTaskFrom(id, from int64) {
	s.mu.Lock()
	s.taskFromID, s.taskFrom = id, from
	s.mu.Unlock()
}

// LoadThrough reads older pages of the main chat until event id is in it,
// or there is no older page; a search result in heya's history opens there.
func (s *State) LoadThrough(ctx context.Context, id int64) {
	for range 200 {
		s.mu.Lock()
		more := s.hasOlder && len(s.events) > 0 && s.events[0].ID > id
		oldest := int64(0)
		if len(s.events) > 0 {
			oldest = s.events[0].ID
		}
		s.mu.Unlock()
		if !more || ctx.Err() != nil {
			return
		}
		s.LoadOlder(ctx)
		s.mu.Lock()
		stuck := len(s.events) == 0 || s.events[0].ID == oldest
		s.mu.Unlock()
		if stuck {
			return
		}
	}
}
