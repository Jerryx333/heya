package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// taskMover is the server call behind MoveTask.
type taskMover interface {
	MoveTask(ctx context.Context, id int64, cwd string) (heyaapi.TaskMoved, error)
}

// MoveTask moves an open task to another directory: the turn under
// way finishes where it is, the next one starts in a new session there.
func (s *State) MoveTask(ctx context.Context, id int64, cwd string) error {
	api, ok := s.currentAPI().(taskMover)
	if !ok {
		return errors.New(locales.ActionNotConnected())
	}
	_, err := api.MoveTask(ctx, id, cwd)
	s.mu.Lock()
	s.taskError = ""
	if err != nil {
		s.taskError = locales.Message("taskCwdChangeFailed", keepError("describe", err))
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		s.RefreshTask(ctx, id)
		s.RefreshTasks(ctx)
	}
	return err
}
