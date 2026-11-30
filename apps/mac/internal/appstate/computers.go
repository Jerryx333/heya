package appstate

import (
	"context"
	"errors"
	"net/url"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

type computersAPI interface {
	Computers(ctx context.Context) (palapi.Computers, error)
}

// Computers reads the owner's other computers (GET /api/computers)
// for Settings → 设备. The error is palapi's as it came, so a 404 from a pal
// before  can be told apart.
func (s *State) Computers(ctx context.Context) (palapi.Computers, error) {
	api, ok := s.currentAPI().(computersAPI)
	if !ok {
		return palapi.Computers{}, errors.New(locales.ActionNotConnected())
	}
	return api.Computers(ctx)
}

// TaskOptions reads the same cells used to validate creation.
func (s *State) TaskOptions(ctx context.Context, query url.Values) (palapi.TaskOptions, error) {
	api, ok := s.currentAPI().(interface {
		TaskOptions(context.Context, url.Values) (palapi.TaskOptions, error)
	})
	if !ok {
		return palapi.TaskOptions{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskOptions(ctx, query)
}
