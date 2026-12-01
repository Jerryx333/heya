package main

import (
	"os"
	"strings"

	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
)

// deviceName is what the terminal shows while the owner confirms: the
// Mac's own name, without the local domain.
func deviceName() string {
	name, err := os.Hostname()
	if err != nil || strings.TrimSpace(name) == "" {
		name = locales.DevicesThisMac()
	}
	name = strings.TrimSpace(strings.TrimSuffix(name, ".local"))
	if name == "" {
		name = locales.DevicesThisMac()
	}
	if flavor.Preview() {
		name = locales.DevicesPreviewName(name)
	}
	if runes := []rune(name); len(runes) > 40 {
		name = string(runes[:40])
	}
	return name
}
