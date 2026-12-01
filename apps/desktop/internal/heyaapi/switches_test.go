package heyaapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestSettingsSwitchesSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	signer := NewSigner(key)
	signer.DeviceID = "test-device"
	client, err := NewClient("http://127.0.0.1:8790", signer)
	if err != nil {
		t.Fatal(err)
	}
	value := SettingsSwitches{Machine: "Test Mac", Shadow: true}
	calls := 0
	client.HTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		if r.Body == nil {
			r.Body = http.NoBody
		}
		raw := verifyRequest(t, r, &key.PublicKey)
		if r.URL.Path != "/api/settings/switches" {
			t.Fatal(r.URL.Path)
		}
		calls++
		if r.Method == "POST" {
			var patch map[string]bool
			if err := json.Unmarshal(raw, &patch); err != nil || len(patch) != 1 {
				t.Fatalf("invalid patch: %v", err)
			}
			for key, on := range patch {
				switch key {
				case "handsoff":
					value.Handsoff = on
				case "autopilotDefault":
					value.AutopilotDefault = on
				case "privacyMask":
					value.PrivacyMask = on
				default:
					t.Fatal(key)
				}
			}
		} else if r.Method != "GET" {
			t.Fatal(r.Method)
		}
		body, _ := json.Marshal(value)
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(body))), Request: r}, nil
	})}
	ctx := context.Background()
	got, err := client.SettingsSwitches(ctx)
	if err != nil || got != value {
		t.Fatal(got, err)
	}
	got, err = client.SaveSettingsSwitch(ctx, SwitchHandsoff, true)
	if err != nil || !got.Handsoff || got.PrivacyMask {
		t.Fatal(got, err)
	}
	got, err = client.SaveSettingsSwitch(ctx, SwitchPrivacyMask, true)
	if err != nil || !got.Handsoff || !got.PrivacyMask || !got.Shadow {
		t.Fatal(got, err, calls)
	}
	got, err = client.SaveSettingsSwitch(ctx, SwitchAutopilotDefault, true)
	if err != nil || !got.AutopilotDefault || !got.Handsoff || !got.PrivacyMask || calls != 4 {
		t.Fatal(got, err, calls)
	}
}
