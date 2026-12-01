package appstate

import (
	"context"

	"heya/apps/desktop/internal/heyaapi"
)

// ReadToday uses the paired client; visibility and refresh belong to the window.
func (s *State) ReadToday(ctx context.Context) (heyaapi.TodayView, error) {
	api, ok := s.currentAPI().(interface {
		Today(context.Context) (heyaapi.TodayView, error)
	})
	if !ok {
		return heyaapi.TodayView{}, errNotPaired
	}
	return api.Today(ctx)
}
