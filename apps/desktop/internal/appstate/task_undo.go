package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func (s *State) UndoTask(ctx context.Context, id int64, offer heyaapi.TaskUndo) (heyaapi.Withdrawn, error) {
	api, ok := s.currentAPI().(interface {
		UndoTask(context.Context, int64, heyaapi.TaskUndo) (heyaapi.Withdrawn, error)
	})
	if !ok {
		return heyaapi.Withdrawn{}, errors.New(locales.TasksUndoUnavailable())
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
