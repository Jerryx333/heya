package main

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

var userSID = regexp.MustCompile(`^S-1(?:-[0-9]+)+$`)

func parseSetupServiceArgs(args []string) (verb, sid string, stopHC, valid bool) {
	if len(args) == 0 || (args[0] != "install-service" && args[0] != "uninstall-service") {
		return "", "", false, false
	}
	verb, _, _ = strings.Cut(args[0], "-")
	if len(args) == 1 {
		return verb, "", false, true
	}
	if !userSID.MatchString(args[1]) {
		return "", "", false, false
	}
	switch {
	case len(args) == 2:
		return verb, args[1], false, true
	case len(args) == 3 && verb == "uninstall" && args[2] == "--stop-hc":
		return verb, args[1], true, true
	default:
		return "", "", false, false
	}
}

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

func uninstallElevatedService(root, sid string, stopHC bool, task func(string, string, string, string) error,
	check func(string, bool) error, command func(installation, string, bool) error) error {
	if err := task(root, filepath.Join(root, "heya"), "uninstall", sid); err != nil || !stopHC {
		return err
	}
	unavailable := false
	err := uninstallStep("stop hc (elevated)", func() error {
		found, err := locate(root, check)
		if err == nil {
			_, err = verifyRelease(found.Directory, found.Active, check)
		}
		if err != nil {
			unavailable = true
			return fmt.Errorf("未能停独立 hc：引擎不可用，仅注销自启任务：%w", err) // l10n:content 卸载诊断日志
		}
		return command(found, "uninstall", true)
	})
	if unavailable {
		return nil
	}
	return err
}
