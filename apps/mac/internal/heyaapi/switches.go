package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

type SettingsSwitch string

const (
	SwitchHandsoff         SettingsSwitch = "handsoff"
	SwitchPrivacyMask      SettingsSwitch = "privacyMask"
	SwitchAutopilotDefault SettingsSwitch = "autopilotDefault"
)

type SettingsSwitches struct {
	AutopilotDefault bool   `json:"autopilotDefault"`
	Handsoff         bool   `json:"handsoff"`
	PrivacyMask      bool   `json:"privacyMask"`
	Shadow           bool   `json:"shadow"`
	Machine          string `json:"machine"`
}

func (c *Client) SettingsSwitches(ctx context.Context) (SettingsSwitches, error) {
	return c.settingsSwitches(ctx, http.MethodGet, nil)
}
func (c *Client) SaveSettingsSwitch(ctx context.Context, key SettingsSwitch, on bool) (SettingsSwitches, error) {
	body, err := json.Marshal(map[SettingsSwitch]bool{key: on})
	if err != nil {
		return SettingsSwitches{}, err
	}
	return c.settingsSwitches(ctx, http.MethodPost, body)
}
func (c *Client) settingsSwitches(ctx context.Context, method string, body []byte) (SettingsSwitches, error) {
	_, data, err := c.perform(ctx, method, "/api/settings/switches", body, performOptions{})
	var out SettingsSwitches
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
