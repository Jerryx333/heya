package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// TaskLockOptions reads what a new task can be locked to. An API
// without the call (a fake in tests) offers no lock.
func (s *State) TaskLockOptions(ctx context.Context) (heyaapi.TaskLockOptions, error) {
	api, ok := s.currentAPI().(interface {
		TaskLockOptions(context.Context) (heyaapi.TaskLockOptions, error)
	})
	if !ok {
		return heyaapi.TaskLockOptions{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskLockOptions(ctx)
}
