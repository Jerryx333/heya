package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/locales"

	"pal/apps/mac/internal/palapi"
)

// ReadTaskTerminal is one GET of task id's terminal: whether it runs
// and how to attach to it. The task page reads it only when the owner opens
// it in Terminal, so
// nothing is read in the background.
func (s *State) ReadTaskTerminal(ctx context.Context, id int64) (palapi.TaskTerminal, error) {
	api := s.currentAPI()
	if api == nil {
		return palapi.TaskTerminal{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskTerminal(ctx, id)
}
