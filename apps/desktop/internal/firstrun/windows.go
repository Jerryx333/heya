package firstrun

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"heya/apps/desktop/locales"
)

type WindowsStatus struct {
	Schema  int
	OK      bool
	Phase   string
	Marker  string
	Failure string
	Error   struct{ Code, Message string }
}

func ParseWindowsStatus(data []byte) (WindowsStatus, error) {
	var result WindowsStatus
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "{") {
			result = WindowsStatus{}
			if err := json.Unmarshal([]byte(line), &result); err != nil {
				return result, locales.NewError("cloudCLIInvalidResponse")
			}
		}
	}
	if result.Schema != 1 {
		return result, locales.NewError("cloudCLIInvalidResponse")
	}
	if !result.OK {
		return result, locales.NewError("windowsSetupFailed")
	}
	switch result.Phase {
	case "check", "tools-ready", "initialized", "background-ready", "desktop-paired", "account-ready", "first-round-complete":
		return result, nil
	default:
		return result, locales.NewError("cloudCLIInvalidResponse")
	}
}

// WaitWindowsRound polls the persisted reply evidence. A successful status read
// distinguishes a missing reply from a backend that could not be checked.
// The polling interval starts when each check finishes.
func WaitWindowsRound(ctx context.Context, interval time.Duration, status func(context.Context) (WindowsStatus, error)) (WindowsStatus, bool) {
	var checked bool
	for ctx.Err() == nil {
		current, err := status(ctx)
		if err == nil {
			checked = true
			if current.Phase == "first-round-complete" || current.Failure != "" {
				return current, true
			}
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return WindowsStatus{}, checked
		case <-timer.C:
		}
	}
	return WindowsStatus{}, checked
}

// WindowsRoundAction selects what the first-round button does.
func WindowsRoundAction(id, failure string) string {
	if id == "" {
		return "send"
	}
	switch failure {
	case "transport":
		return "retry"
	case "rate-limit", "auth", "unsupported-model", "model":
		return "send"
	default:
		return "check"
	}
}
