package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
)

func (s *State) OrderRuns(ctx context.Context, task, order, run int64) (heyaapi.OrderRunRecords, error) {
	api, ok := s.currentAPI().(interface {
		OrderRuns(context.Context, int64, int64, int64) (heyaapi.OrderRunRecords, error)
	})
	if !ok {
		return heyaapi.OrderRunRecords{}, errors.New("order runs unavailable")
	}
	return api.OrderRuns(ctx, task, order, run)
}
