package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
)

// taskPinner and taskLaterer are the API's PinTask and LaterTask, apart from
// the API interface so a stand-in without them still is one.
type taskPinner interface {
	PinTask(ctx context.Context, id int64, pinned bool) error
}

type taskLaterer interface {
	LaterTask(ctx context.Context, id int64, later bool) error
}

// PinTask pins a task to the top of the list or unpins it; the list
// read again shows it. The error says why in words for the left column,
// which shows it whatever page is open.
func (s *State) PinTask(ctx context.Context, id int64, pinned bool) error {
	api, _ := s.currentAPI().(taskPinner)
	if api == nil {
		return s.markTask(ctx, nil, locales.PinsPin())
	}
	return s.markTask(ctx, func() error { return api.PinTask(ctx, id, pinned) }, locales.PinsPin())
}

// LaterTask keeps a task for later or takes it out of Later, as PinTask.
func (s *State) LaterTask(ctx context.Context, id int64, later bool) error {
	api, _ := s.currentAPI().(taskLaterer)
	if api == nil {
		return s.markTask(ctx, nil, locales.PinsLater())
	}
	return s.markTask(ctx, func() error { return api.LaterTask(ctx, id, later) }, locales.PinsLater())
}

// markTask runs a mark's call, nil when not connected, and reads the list again.
func (s *State) markTask(ctx context.Context, call func() error, what string) error {
	if call == nil {
		return errors.New(locales.ActionNotConnected())
	}
	if err := call(); err != nil {
		return errors.New(describe(err))
	}
	s.RefreshTasks(ctx)
	return nil
}
