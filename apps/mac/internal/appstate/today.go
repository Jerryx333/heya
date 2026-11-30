package appstate

import (
	"context"

	"pal/apps/mac/internal/palapi"
)

// ReadToday uses the paired client; visibility and refresh belong to the window.
func (s *State) ReadToday(ctx context.Context) (palapi.TodayView, error) {
	api, ok := s.currentAPI().(interface {
		Today(context.Context) (palapi.TodayView, error)
	})
	if !ok {
		return palapi.TodayView{}, errNotPaired
	}
	return api.Today(ctx)
}
