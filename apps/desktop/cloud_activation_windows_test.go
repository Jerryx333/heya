package main

import (
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
)

func TestCloudTrialDeadlineStopsWindowsPairConnected(t *testing.T) {
	a := newAppWith(appstate.Deps{Now: func() time.Time { return testNow }})
	deadline := testNow.Unix()
	activated := false
	a.cloud = &cloudState{session: &cloud.Session{}, account: cloud.Account{
		Activated: &activated, Trial: &cloud.Trial{EndsAt: &deadline},
	}}
	a.windows.status.Phase = "background-ready"
	a.windowsPairConnected(t.Context(), appstate.Snapshot{Connection: appstate.Connected})
	if a.windows.started || a.windows.pairChecked || a.windows.busy {
		t.Fatal("试用结束后，自动配对仍推进了 Windows 首次引导")
	}
}
