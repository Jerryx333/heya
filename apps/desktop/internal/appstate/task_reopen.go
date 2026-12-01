package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// taskReopener is the part of the API that opens a closed task again.
type taskReopener interface {
	ReopenTask(ctx context.Context, id int64) (heyaapi.TaskReopened, error)
}

// ReopenTask opens a closed or stopped task again, on its old conversation
// when heya can go on with it. The answer's Note, when heya started a new
// conversation instead, is for the page to show; failures go to TaskError.
func (s *State) ReopenTask(ctx context.Context, id int64) (heyaapi.TaskReopened, error) {
	api, ok := s.currentAPI().(taskReopener)
	if !ok {
		return heyaapi.TaskReopened{}, errors.New(locales.ActionNotConnected())
	}
	result, err := api.ReopenTask(ctx, id)
	s.mu.Lock()
	s.taskError = ""
	if err != nil {
		s.taskError = keepError("describe", err)
	} else if result.Conflict && result.Note != "" {
		s.taskError = result.Note
	} else if result.Conflict {
		s.taskError = locales.Message("taskReopenStateChanged", taskStatusMessage(result.Status))
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		s.RefreshTask(ctx, id)
		s.RefreshTasks(ctx)
	}
	return result, err
}
