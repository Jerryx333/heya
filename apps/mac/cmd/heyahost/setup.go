package main

import (
	"fmt"
	"regexp"
)

var userSID = regexp.MustCompile(`^S-1(?:-[0-9]+)+$`)

func serviceElevationArgs(verb, currentSID, expectedSID string, splitToken, elevated bool) ([]string, error) {
	if verb != "install" && verb != "uninstall" || !userSID.MatchString(currentSID) ||
		expectedSID != "" && (!elevated || expectedSID != currentSID) {
		return nil, fmt.Errorf("invalid Windows service command or Windows user SID")
	}
	if expectedSID == "" && splitToken && !elevated {
		return []string{verb + "-service", currentSID}, nil
	}
	return nil, nil
}
