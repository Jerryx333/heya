package appstate

import (
	"context"
	"errors"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

type cloudUsersAPI interface {
	CloudUsers(ctx context.Context, fresh bool) (palapi.CloudUsers, error)
}

type cloudUsersLastAPI interface {
	CloudUsersLast(ctx context.Context) (palapi.CloudUsers, error)
}

// CloudUsersLast is pal's last list at once, so the tab shows before
// the slow read; any error but palapi.ErrNoCloudUsers means "do the slow read".
func (s *State) CloudUsersLast(ctx context.Context) (palapi.CloudUsers, error) {
	api, ok := s.currentAPI().(cloudUsersLastAPI)
	if !ok {
		return palapi.CloudUsers{}, errors.New(locales.ActionNotConnected())
	}
	return api.CloudUsersLast(ctx)
}

// CloudUsers reads the 所有用户 page  from pal; palapi.ErrNoCloudUsers
// when this pal has none.
func (s *State) CloudUsers(ctx context.Context, fresh bool) (palapi.CloudUsers, error) {
	api, ok := s.currentAPI().(cloudUsersAPI)
	if !ok {
		return palapi.CloudUsers{}, errors.New(locales.ActionNotConnected())
	}
	users, err := api.CloudUsers(ctx, fresh)
	if err != nil && !errors.Is(err, palapi.ErrNoCloudUsers) {
		return users, errors.New(describe(err))
	}
	return users, err
}
