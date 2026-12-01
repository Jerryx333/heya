package main

import (
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
)

func TestAndroidDevicePresentation(t *testing.T) {
	for _, lang := range []string{"zh-Hans", "en"} {
		t.Run(lang, func(t *testing.T) {
			tt := ui.NewTester(func(c *ui.Context) {}, 100, 100)
			showLanguage(t, tt, lang)
			if got := deviceLine(cloud.Device{Kind: "client", Platform: "android"}); got != "Android" {
				t.Errorf("deviceLine = %q", got)
			}
			if got := askingKind(cloud.Asking{Kind: "client", Platform: "android"}); got != "Android" {
				t.Errorf("askingKind = %q", got)
			}
			// A host keeps its existing label even when it supplies a platform.
			if got := askingKind(cloud.Asking{Kind: "host", Platform: "android"}); got != askingKind(cloud.Asking{Kind: "host"}) {
				t.Errorf("host askingKind = %q", got)
			}
			if got := deviceCounts(nil); got != "" {
				t.Errorf("empty deviceCounts = %q", got)
			}
			for n, want := range map[int]string{0: "手机 0 台，Mac 1 台，其他 1 台。", 1: "手机 1 台，Mac 1 台，其他 1 台。", 2: "手机 2 台，Mac 1 台，其他 1 台。"} {
				devices := []cloud.Device{{Kind: "host"}, {Kind: "client"}}
				if n > 0 {
					devices = append(devices, cloud.Device{Kind: "client", Platform: "android"})
				}
				if n > 1 {
					devices = append(devices, cloud.Device{Kind: "client", Platform: "ios"})
				}
				if lang == "en" {
					want = []string{"0 phones, 1 Mac, 1 other device. ", "1 phone, 1 Mac, 1 other device. ", "2 phones, 1 Mac, 1 other device. "}[n]
				}
				if got := deviceCounts(devices); got != want {
					t.Errorf("%d phones: got %q, want %q", n, got, want)
				}
			}
		})
	}
}

func TestWindowsDevicePresentation(t *testing.T) {
	if got := deviceLine(cloud.Device{Kind: "client", Platform: "windows"}); got != "Windows" {
		t.Errorf("deviceLine = %q", got)
	}
	if got := askingKind(cloud.Asking{Kind: "client", Platform: "windows"}); got != "Windows" {
		t.Errorf("askingKind = %q", got)
	}
}

func TestAndroidSortsWithPhones(t *testing.T) {
	devices := []cloud.Device{
		{ID: "other", Kind: "client"}, {ID: "android", Kind: "client", Platform: "android"},
		{ID: "ios", Kind: "client", Platform: "ios"}, {ID: "host", Kind: "host"},
		{ID: "self", Kind: "client", Platform: "mac", Self: true},
	}
	var ids []string
	for _, d := range sortDevices(devices) {
		ids = append(ids, d.ID)
	}
	if !slices.Equal(ids, []string{"self", "host", "android", "ios", "other"}) {
		t.Fatalf("sortDevices = %v", ids)
	}
}
