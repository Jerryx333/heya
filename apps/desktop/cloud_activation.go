package main

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/locales"
)

type cloudActivation struct {
	required    bool
	open        bool
	busy        bool
	code        string
	err         string
	recoveredAt time.Time
}

func (a *App) observeCloudActivation() {
	cs := a.cloud
	cs.client.OnActivationRequired = func(device string, started time.Time) {
		a.uiUpdate(func() {
			if a.cloud == cs && cs.session != nil && cs.session.Device == device {
				a.requireActivation(started)
			}
		})
	}
}

func (a *App) relayActivationRequired(started time.Time) {
	a.uiUpdate(func() {
		if cs := a.cloud; cs != nil && cs.session != nil {
			a.requireActivation(started)
		}
	})
}

func (a *App) requireActivation(started time.Time) {
	v := &a.cloud.activation
	if v.required || started.Before(v.recoveredAt) {
		return
	}
	v.required = true
	a.refreshCloud()
}

func (a *App) trialExpired() bool {
	cs := a.cloud
	if cs == nil || cs.session == nil {
		return false
	}
	if cs.activation.required {
		return true
	}
	return !cs.account.IsActivated() && cs.account.Trial != nil && cs.account.Trial.EndsAt != nil &&
		!a.now().Before(time.Unix(*cs.account.Trial.EndsAt, 0))
}

// syncTrialGate runs on the UI thread, including while the main window is hidden.
func (a *App) syncTrialGate() bool {
	locked := a.trialExpired()
	if a.trialLocked.Swap(locked) != locked {
		if locked {
			a.dropQuestion()
			a.hideApp()
			a.today.Left()
			a.state.ShowTerminal("")
			a.closeMenus()
			a.closeSettingsMenus()
			a.cancelShortcutRecording()
		}
		a.updateTray()
	}
	return locked
}

func (a *App) saveCloudTrial() {
	cs := a.cloud
	cs.session.Trial, cs.session.Activated = cs.account.Trial, cs.account.Activated
	if err := cloud.SaveSession(cs.blob, *cs.session); err != nil {
		a.log.Error("save cloud trial status")
	}
}

func (a *App) recoverCloudActivation() {
	cs := a.cloud
	cs.activation = cloudActivation{recoveredAt: time.Now()}
	cs.joinTry, cs.joinStop, cs.joinErr = time.Time{}, false, ""
}

func (a *App) activateCloud() {
	cs := a.cloud
	v := &cs.activation
	code := strings.TrimSpace(v.code)
	if cs.session == nil || v.busy || code == "" {
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		v.err = locales.CloudActivationFailed()
		return
	}
	session := cs.session
	ctx := a.context()
	v.busy, v.err = true, ""
	a.run(func() {
		err := cs.client.Activate(ctx, signer, code)
		a.uiUpdate(func() {
			if cs.session != session {
				return
			}
			v.busy = false
			var response *cloud.Error
			if errors.As(err, &response) && response.Status == http.StatusForbidden && response.Code == "forbidden" {
				cs.stopRefresh()
				a.refreshCloud()
				return
			}
			switch cloud.Code(err) {
			case "bad-code", "invalid":
				v.err = locales.CloudActivationBadCode()
			default:
				if err != nil {
					v.err = locales.CloudActivationFailed()
					if errors.Is(err, cloud.ErrUnreachable) {
						v.err = locales.CloudActivationNetwork()
					}
					return
				}
				a.recoverCloudActivation()
				activated := true
				cs.account.Activated = &activated
				a.saveCloudTrial()
				cs.stopRefresh()
				a.refreshCloud()
				a.state.RetryRelay()
			}
		})
		a.stateChanged()
	})
}
