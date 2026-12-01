package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// ReadTaskTerminal is one GET of task id's terminal: whether it runs
// and how to attach to it. The task page reads it only when the owner opens
// it in Terminal, so
// nothing is read in the background.
func (s *State) ReadTaskTerminal(ctx context.Context, id int64) (heyaapi.TaskTerminal, error) {
	api := s.currentAPI()
	if api == nil {
		return heyaapi.TaskTerminal{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskTerminal(ctx, id)
}
