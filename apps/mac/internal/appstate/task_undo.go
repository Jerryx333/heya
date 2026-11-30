package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

func (s *State) UndoTask(ctx context.Context, id int64, offer palapi.TaskUndo) (palapi.Withdrawn, error) {
	api, ok := s.currentAPI().(interface {
		UndoTask(context.Context, int64, palapi.TaskUndo) (palapi.Withdrawn, error)
	})
	if !ok {
		return palapi.Withdrawn{}, errors.New(locales.TasksUndoUnavailable())
	}
	result, err := api.UndoTask(ctx, id, offer)
	s.mu.Lock()
	s.taskError = ""
	if err != nil {
		s.taskError = keepError("describe", err)
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		s.RefreshTask(ctx, id)
		s.RefreshTasks(ctx)
	}
	return result, err
}
