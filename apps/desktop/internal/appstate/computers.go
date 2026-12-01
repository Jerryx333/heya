package appstate

import (
	"context"
	"errors"
	"net/url"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

type computersAPI interface {
	Computers(ctx context.Context) (heyaapi.Computers, error)
}

// Computers reads the owner's other computers (GET /api/computers)
// for Settings → 设备. The error is heyaapi's as it came, so a 404 from a heya
// before  can be told apart.
func (s *State) Computers(ctx context.Context) (heyaapi.Computers, error) {
	api, ok := s.currentAPI().(computersAPI)
	if !ok {
		return heyaapi.Computers{}, errors.New(locales.ActionNotConnected())
	}
	return api.Computers(ctx)
}

// TaskOptions reads the same cells used to validate creation.
func (s *State) TaskOptions(ctx context.Context, query url.Values) (heyaapi.TaskOptions, error) {
	api, ok := s.currentAPI().(interface {
		TaskOptions(context.Context, url.Values) (heyaapi.TaskOptions, error)
	})
	if !ok {
		return heyaapi.TaskOptions{}, errors.New(locales.ActionNotConnected())
	}
	return api.TaskOptions(ctx, query)
}
