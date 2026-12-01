package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

type cloudUsersAPI interface {
	CloudUsers(ctx context.Context, fresh bool) (heyaapi.CloudUsers, error)
}

type cloudUsersLastAPI interface {
	CloudUsersLast(ctx context.Context) (heyaapi.CloudUsers, error)
}

// CloudUsersLast is heya's last list at once, so the tab shows before
// the slow read; any error but heyaapi.ErrNoCloudUsers means "do the slow read".
func (s *State) CloudUsersLast(ctx context.Context) (heyaapi.CloudUsers, error) {
	api, ok := s.currentAPI().(cloudUsersLastAPI)
	if !ok {
		return heyaapi.CloudUsers{}, errors.New(locales.ActionNotConnected())
	}
	return api.CloudUsersLast(ctx)
}

// CloudUsers reads the 所有用户 page  from heya; heyaapi.ErrNoCloudUsers
// when this heya has none.
func (s *State) CloudUsers(ctx context.Context, fresh bool) (heyaapi.CloudUsers, error) {
	api, ok := s.currentAPI().(cloudUsersAPI)
	if !ok {
		return heyaapi.CloudUsers{}, errors.New(locales.ActionNotConnected())
	}
	users, err := api.CloudUsers(ctx, fresh)
	if err != nil && !errors.Is(err, heyaapi.ErrNoCloudUsers) {
		return users, errors.New(describe(err))
	}
	return users, err
}
