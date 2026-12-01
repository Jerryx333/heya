package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

type personalAPI interface {
	PersonalSettings(context.Context) (heyaapi.PersonalSettings, error)
	SavePersonalSetting(context.Context, bool, string, string) (heyaapi.PersonalSettings, error)
}

func (s *State) PersonalSettings(ctx context.Context) (heyaapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(personalAPI)
	if !ok {
		return heyaapi.PersonalSettings{}, errors.New(locales.PersonalLoadFailed())
	}
	return api.PersonalSettings(ctx)
}
func (s *State) SavePersonalSetting(ctx context.Context, habits bool, value, base string) (heyaapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(personalAPI)
	if !ok {
		return heyaapi.PersonalSettings{}, errors.New(locales.PersonalSaveFailed())
	}
	return api.SavePersonalSetting(ctx, habits, value, base)
}

func (s *State) ResetPersonalHabits(ctx context.Context) (heyaapi.PersonalSettings, error) {
	api, ok := s.currentAPI().(interface {
		ResetPersonalHabits(context.Context) (heyaapi.PersonalSettings, error)
	})
	if !ok {
		return heyaapi.PersonalSettings{}, errors.New(locales.PersonalSaveFailed())
	}
	return api.ResetPersonalHabits(ctx)
}
