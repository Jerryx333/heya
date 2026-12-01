package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
)

type autopilotAPI interface {
	SetTaskAutopilot(context.Context, int64, bool) error
	AutopilotReport(context.Context) (*heyaapi.AutopilotReport, error)
	CloseAutopilotTasks(context.Context, string, []int64) ([]heyaapi.AutopilotCloseResult, error)
}

func (s *State) SetTaskAutopilot(ctx context.Context, id int64, enabled bool) error {
	api, ok := s.currentAPI().(autopilotAPI)
	if !ok {
		return errors.New("not connected")
	}
	if err := api.SetTaskAutopilot(ctx, id, enabled); err != nil {
		return err
	}
	s.RefreshTask(ctx, id)
	s.RefreshTasks(ctx)
	return nil
}

func (s *State) AutopilotReport(ctx context.Context) (*heyaapi.AutopilotReport, error) {
	api, ok := s.currentAPI().(autopilotAPI)
	if !ok {
		return nil, errors.New("not connected")
	}
	return api.AutopilotReport(ctx)
}

func (s *State) CloseAutopilotTasks(ctx context.Context, date string, ids []int64) ([]heyaapi.AutopilotCloseResult, error) {
	api, ok := s.currentAPI().(autopilotAPI)
	if !ok {
		return nil, errors.New("not connected")
	}
	results, err := api.CloseAutopilotTasks(ctx, date, ids)
	if err == nil {
		s.RefreshTasks(ctx)
	}
	return results, err
}
