package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

type personalAPI interface {
	PersonalSettings(context.Context) (palapi.PersonalSettings, error)
	SavePersonalSetting(context.Context, bool, string, string) (palapi.PersonalSettings, error)
}

func (s *State) PersonalSettings(ctx context.Context) (palapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(personalAPI)
	if !ok {
		return palapi.PersonalSettings{}, errors.New(locales.PersonalLoadFailed())
	}
	return api.PersonalSettings(ctx)
}
func (s *State) SavePersonalSetting(ctx context.Context, habits bool, value, base string) (palapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(personalAPI)
	if !ok {
		return palapi.PersonalSettings{}, errors.New(locales.PersonalSaveFailed())
	}
	return api.SavePersonalSetting(ctx, habits, value, base)
}

func (s *State) ResetPersonalHabits(ctx context.Context) (palapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(interface {
		ResetPersonalHabits(context.Context) (palapi.PersonalSettings, error)
	})
	if !ok {
		return palapi.PersonalSettings{}, errors.New(locales.PersonalSaveFailed())
	}
	return api.ResetPersonalHabits(ctx)
}
