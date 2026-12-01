package appstate

import "context"

// GoTask lets a task waiting for its directory go ahead now (Heya's 放行):
// its turn starts while the other one still works there.
func (s *State) GoTask(ctx context.Context, id int64) error {
	return s.taskAction(ctx, id, "go")
}
