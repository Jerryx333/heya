package main

import (
	"context"
	"fmt"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func (api *testAPI) SettingsSwitches(context.Context) (heyaapi.SettingsSwitches, error) {
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.switchesFail {
		return heyaapi.SettingsSwitches{}, &heyaapi.Error{Status: 503, Code: "switches-unavailable"}
	}
	return api.switchesValue, nil
}
func (api *testAPI) SaveSettingsSwitch(_ context.Context, key heyaapi.SettingsSwitch, on bool) (heyaapi.SettingsSwitches, error) {
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.switchesFail {
		return heyaapi.SettingsSwitches{}, &heyaapi.Error{Status: 503, Code: "switches-unavailable"}
	}
	api.switchesSaves = append(api.switchesSaves, fmt.Sprintf(`{"%s":%t}`, key, on))
	switch key {
	case heyaapi.SwitchHandsoff:
		api.switchesValue.Handsoff = on
	case heyaapi.SwitchPrivacyMask:
		api.switchesValue.PrivacyMask = on
	case heyaapi.SwitchAutopilotDefault:
		api.switchesValue.AutopilotDefault = on
	}
	return api.switchesValue, nil
}
func TestSwitchesSettings(t *testing.T) {
	api := &testAPI{switchesValue: heyaapi.SettingsSwitches{Machine: "Test Mac"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadSwitches()
	tt := ui.NewTester(a.switchesSettings, 800, 500)
	tt.Frame()
	for _, text := range []string{"派单", "主导不动手", "隐私遮罩", "新任务默认开自动驾驶", "这台电脑：Test Mac（仅影响当前连接的电脑）"} {
		if !tt.HasText(text) {
			t.Fatalf("missing %s", text)
		}
	}
	a.saveSwitch(heyaapi.SwitchAutopilotDefault, true)
	if !a.switches.value.AutopilotDefault || a.switches.value.Handsoff || a.switches.value.PrivacyMask {
		t.Fatal(a.switches)
	}
	a.saveSwitch(heyaapi.SwitchHandsoff, true)
	if !a.switches.value.Handsoff || a.switches.value.PrivacyMask {
		t.Fatal(a.switches)
	}
	api.mu.Lock()
	api.switchesFail = true
	api.mu.Unlock()
	a.saveSwitch(heyaapi.SwitchPrivacyMask, true)
	if !a.switches.failed || a.switches.value.PrivacyMask {
		t.Fatal("failed write looked successful")
	}
	api.mu.Lock()
	api.switchesFail = false
	api.switchesValue.PrivacyMask = true
	api.mu.Unlock()
	a.state.HandleFrame(a.context(), "settings", []byte(`{"rev":1}`))
	tt.Frame()
	if !a.switches.value.PrivacyMask || a.switches.failed {
		t.Fatal("settings frame did not reload")
	}
	api.mu.Lock()
	api.switchesValue.Handsoff = false
	api.mu.Unlock()
	a.selectSettings()
	if a.switches.value.Handsoff {
		t.Fatal("entry did not reload")
	}
}
