package appstate

import (
	"context"
	"errors"
	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

type switchesAPI interface {
	SettingsSwitches(context.Context) (palapi.SettingsSwitches, error)
	SaveSettingsSwitch(context.Context, palapi.SettingsSwitch, bool) (palapi.SettingsSwitches, error)
}

func (s *State) SettingsSwitches(ctx context.Context) (palapi.SettingsSwitches, error) {
	api, ok := s.currentAPI().(switchesAPI)
	if !ok {
		return palapi.SettingsSwitches{}, errors.New(locales.SwitchesFailed())
	}
	return api.SettingsSwitches(ctx)
}
func (s *State) SaveSettingsSwitch(ctx context.Context, key palapi.SettingsSwitch, on bool) (palapi.SettingsSwitches, error) {
	api, ok := s.currentAPI().(switchesAPI)
	if !ok {
		return palapi.SettingsSwitches{}, errors.New(locales.SwitchesFailed())
	}
	return api.SaveSettingsSwitch(ctx, key, on)
}
