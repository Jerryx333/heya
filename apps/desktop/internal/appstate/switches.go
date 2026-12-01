package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

type switchesAPI interface {
	SettingsSwitches(context.Context) (heyaapi.SettingsSwitches, error)
	SaveSettingsSwitch(context.Context, heyaapi.SettingsSwitch, bool) (heyaapi.SettingsSwitches, error)
}

func (s *State) SettingsSwitches(ctx context.Context) (heyaapi.SettingsSwitches, error) {
	api, ok := s.currentAPI().(switchesAPI)
	if !ok {
		return heyaapi.SettingsSwitches{}, errors.New(locales.SwitchesFailed())
	}
	return api.SettingsSwitches(ctx)
}
func (s *State) SaveSettingsSwitch(ctx context.Context, key heyaapi.SettingsSwitch, on bool) (heyaapi.SettingsSwitches, error) {
	api, ok := s.currentAPI().(switchesAPI)
	if !ok {
		return heyaapi.SettingsSwitches{}, errors.New(locales.SwitchesFailed())
	}
	return api.SaveSettingsSwitch(ctx, key, on)
}
