package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/locales"

	"pal/apps/mac/internal/palapi"
)

// TaskLockOptions reads what a new task can be locked to. An API
// without the call (a fake in tests) offers no lock.
func (s *State) TaskLockOptions(ctx context.Context) (palapi.TaskLockOptions, error) {
	api, ok := s.currentAPI().(interface {
		TaskLockOptions(context.Context) (palapi.TaskLockOptions, error)
	})
	if !ok {
		return palapi.TaskLockOptions{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskLockOptions(ctx)
}
