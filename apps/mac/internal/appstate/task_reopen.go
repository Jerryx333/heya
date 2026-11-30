package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/locales"

	"pal/apps/mac/internal/palapi"
)

// taskReopener is the part of the API that opens a closed task again.
type taskReopener interface {
	ReopenTask(ctx context.Context, id int64) (palapi.TaskReopened, error)
}

// ReopenTask opens a closed or stopped task again, on its old conversation
// when pal can go on with it. The answer's Note, when pal started a new
// conversation instead, is for the page to show; failures go to TaskError.
func (s *State) ReopenTask(ctx context.Context, id int64) (palapi.TaskReopened, error) {
	api, ok := s.currentAPI().(taskReopener)
	if !ok {
		return palapi.TaskReopened{}, errors.New(locales.ActionNotConnected())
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
