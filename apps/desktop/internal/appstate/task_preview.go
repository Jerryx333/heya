package appstate

import (
	"context"

	"heya/apps/desktop/internal/heyaapi"
)

// seatPreviewer is the part of the API that can say what a model switch would do; an older daemon, a demo
// or a test double may not have it.
type seatPreviewer interface {
	PreviewTaskSeat(ctx context.Context, id int64, seat, effort, model string) (heyaapi.TaskSeatSwitched, error)
}

// PreviewTaskSeat says whether switching the task to that seat carries on its conversation (resume), and whether it
// could tell at all (known): a refusal or an older daemon is not known, and the switch is asked as before.
func (s *State) PreviewTaskSeat(ctx context.Context, id int64, seat, effort, model string) (resume, known bool) {
	api, ok := s.currentAPI().(seatPreviewer)
	if !ok {
		return false, false
	}
	result, err := api.PreviewTaskSeat(ctx, id, seat, effort, model)
	if err != nil {
		return false, false
	}
	return result.Resume, true
}
