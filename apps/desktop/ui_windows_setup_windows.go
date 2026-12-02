package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/heyacli"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type windowsSetup struct {
	status          firstrun.WindowsStatus
	busy            bool
	tool            string
	started         bool
	pairChecked     bool
	roundID         string
	roundFailure    string
	choosingAccount bool
	pollingRound    bool
	accountsLoaded  bool
	err             error
}

func (a *App) beginWindowsSetup(ctx context.Context) bool {
	a.windowsSetupStep(ctx, "check")
	return true
}

// A completed automatic pairing advances the same guide as the Pair button.
func (a *App) windowsPairConnected(ctx context.Context, snapshot appstate.Snapshot) {
	if a.trialExpired() {
		return
	}
	w := &a.windows
	if snapshot.Pairing {
		w.pairChecked = false
	}
	if w.status.Phase == "background-ready" && !w.busy && !w.pairChecked && !snapshot.Pairing &&
		(snapshot.Connection == appstate.Connected || snapshot.Connection == appstate.Locked) {
		w.started, w.pairChecked = true, true
		a.windowsSetupStep(ctx, "check")
	}
}

func (a *App) windowsSetupCLI(ctx context.Context, args ...string) (firstrun.WindowsStatus, error) {
	a.log.Info("windows setup command", "step", args[0])
	cmd, err := heyacli.WindowsCommand(ctx, append(append([]string{"setup", "windows"}, args...), "--json")...)
	if err != nil {
		a.log.Error("windows setup launch", "step", args[0], "err", err)
		return firstrun.WindowsStatus{}, locales.NewError("cloudCLILaunchFailed")
	}
	out, runErr := cmd.Output()
	status, err := firstrun.ParseWindowsStatus(out)
	if runErr != nil || err != nil {
		a.log.Error("windows setup command failed", "step", args[0], "code", status.Error.Code, "err", runErr)
	}
	if err != nil && status.Error.Message != "" {
		if strings.HasPrefix(status.Error.Message, "Windows Claude Code 的 .claude.json 配置无法原子写入（") { // l10n:content 后台诊断前缀
			a.log.Error("windows setup Claude configuration", "err", status.Error.Message)
		}
		return status, errors.New(status.Error.Message)
	}
	if runErr != nil && err == nil {
		return status, locales.NewError("windowsSetupFailed")
	}
	return status, err
}

func (a *App) windowsSetupStep(ctx context.Context, step string, args ...string) {
	w := &a.windows
	if w.busy {
		return
	}
	w.busy, w.err = true, nil
	a.log.Info("windows setup step", "step", step)
	a.run(func() {
		ctx, cancel := context.WithTimeout(ctx, 12*time.Minute)
		defer cancel()
		status, err := a.runWindowsSetupStep(ctx, step, args, func() error {
			snapshot := a.state.Snapshot()
			if !snapshot.Pairing && (snapshot.Connection == appstate.Connected || snapshot.Connection == appstate.Locked) {
				return nil
			}
			if err := a.state.AutoPair(a.context(), deviceName()); err != nil {
				return err
			}
			ticker := time.NewTicker(250 * time.Millisecond)
			defer ticker.Stop()
			for a.state.Snapshot().Pairing {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-ticker.C:
				}
			}
			if note := a.state.Snapshot().PairingError; note != "" {
				return errors.New(note)
			}
			return nil
		})
		if err != nil {
			a.log.Error("windows setup step failed", "step", step, "type", fmt.Sprintf("%T", err))
		} else {
			a.log.Info("windows setup step complete", "step", step, "phase", status.Phase)
		}
		a.uiUpdate(func() {
			w.busy, w.err, w.tool = false, err, ""
			if err != nil {
				return
			}
			w.status = status
			if step == "account" {
				w.choosingAccount = false
			}
			if status.Phase == "first-round-complete" {
				a.selectChat()
			}
			if step == "pair" {
				w.started = true
			}
			// Login may have committed just before a desktop restart. Resume
			// replacing the old local credentials before connecting with them.
			if !w.started && a.cloud != nil && a.cloud.session != nil &&
				(status.Phase == "background-ready" || status.Phase == "desktop-paired" ||
					status.Phase == "account-ready" || status.Phase == "first-round-complete") && a.rekeyPairing() {
				w.started = true
				return
			}
			if !w.started && (status.Phase == "desktop-paired" || status.Phase == "account-ready" || status.Phase == "first-round-complete") {
				w.started = true
				go a.state.Start(a.context())
			}
		})
		a.stateChanged()
	})
}

func (a *App) runWindowsSetupStep(ctx context.Context, step string, args []string, pair func() error) (firstrun.WindowsStatus, error) {
	switch step {
	case "tools":
		for _, tool := range []struct{ id, label string }{
			{"hc", "herdr-core"}, {"git", "Git"}, {"codex", "Codex"}, {"claude", "Claude Code"},
		} {
			a.uiUpdate(func() { a.windows.tool = tool.label })
			a.log.Info("windows setup tool", "tool", tool.label)
			if status, err := a.windowsSetupCLI(ctx, "ensure-tool", tool.id); err != nil {
				return status, err
			}
		}
	case "service":
		if err := heyacli.WindowsInstallService(ctx); err != nil {
			a.log.Error("windows setup service", "err", err)
			return firstrun.WindowsStatus{}, locales.NewError("windowsSetupFailed")
		}
	case "pair":
		if err := pair(); err != nil {
			return firstrun.WindowsStatus{}, err
		}
	case "account":
		if status, err := a.windowsSetupCLI(ctx, "probe-account", args[0]); err != nil {
			return status, err
		}
		return a.windowsSetupCLI(ctx, "apply-account", args[0])
	default:
		return a.windowsSetupCLI(ctx, append([]string{step}, args...)...)
	}
	return a.windowsSetupCLI(ctx, "status")
}

func (a *App) windowsSetupView(c *ui.Context, snapshot appstate.Snapshot) bool {
	// Web and test apps do not own the installed Windows backend.
	if !a.desktop || a.windows.status.Phase == "first-round-complete" {
		return false
	}
	w := &a.windows
	if w.started && snapshot.Connection == appstate.Locked {
		a.lockedView(c, snapshot)
		return true
	}
	if w.started && (snapshot.Connection == appstate.Unpaired || snapshot.Connection == appstate.Revoked) {
		a.pairingView(c, snapshot)
		return true
	}
	a.firstCard(c, true, func() {
		firstNote(c, locales.SetupIntro())
		if w.err != nil {
			kit.ErrorRow(c, w.err.Error())
		}
		if w.busy {
			if w.tool != "" {
				a.waitLine(c, locales.WindowsSetupToolProgress(w.tool))
			} else {
				a.waitLine(c, locales.CommonLoading())
			}
			return
		}
		ctx := a.context()
		switch w.status.Phase {
		case "check":
			if kit.PrimaryButton(c, locales.WindowsSetupTools()).Clicked() {
				a.windowsSetupStep(ctx, "tools")
			}
		case "tools-ready":
			if kit.PrimaryButton(c, locales.WindowsSetupInit()).Clicked() {
				a.windowsSetupStep(ctx, "init", "--agent", "codex")
			}
		case "initialized":
			if kit.PrimaryButton(c, locales.WindowsSetupService()).Clicked() {
				a.windowsSetupStep(ctx, "service")
			}
		case "background-ready":
			if kit.PrimaryButton(c, locales.WindowsSetupPair()).Clicked() {
				a.windowsSetupStep(ctx, "pair")
			}
		case "desktop-paired":
			a.windowsAccountStep(c, snapshot)
		case "account-ready":
			if w.choosingAccount {
				a.windowsAccountStep(c, snapshot)
			} else {
				a.windowsRoundStep(c, snapshot)
			}
		default:
			if kit.PrimaryButton(c, locales.WindowsSetupCheck()).Clicked() {
				a.windowsSetupStep(ctx, "check")
			}
		}
		if w.status.Phase != "" && w.status.Phase != "account-ready" && kit.PrimaryButton(c, locales.CommonRetry()).Clicked() {
			a.windowsSetupStep(ctx, "status")
		}
	})
	a.aiAddModal(c)
	return true
}

func (a *App) windowsAccountStep(c *ui.Context, snapshot appstate.Snapshot) {
	ctx := a.context()
	ui.Text(c, locales.WindowsSetupAccount()).Pretty()
	if snapshot.Connection != appstate.Connected {
		a.windows.accountsLoaded = false
		return
	}
	if !a.windows.accountsLoaded {
		a.windows.accountsLoaded = true
		a.run(func() { a.state.RefreshAgents(ctx) })
	}
	if kit.PrimaryButton(c, locales.AiAddTitle()).Clicked() {
		a.openAIAdd()
		a.aiAdd.onAdded = func(heyaapi.AddedAIProvider) { a.run(func() { a.state.RefreshAgents(ctx) }) }
	}
	if kit.PrimaryButton(c, locales.CommonSearch()).Clicked() {
		a.run(func() { a.state.RefreshAgents(ctx) })
	}
	agents := a.state.AgentsView()
	if agents.Error != "" {
		kit.ErrorRow(c, agents.Error)
	}
	if page := agents.Page; page != nil {
		firstNote(c, locales.WindowsSetupAccountChoice())
		for _, agent := range page.Agents {
			if agent.ID != "codex" && agent.ID != "claude-code" {
				continue
			}
			for _, account := range agent.Accounts {
				if !agent.On || !account.On {
					continue
				}
				for _, model := range account.Models {
					if !model.On || model.AliasOf != "" {
						continue
					}
					pick := heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID, Effort: model.DefaultEffort}
					if kit.PrimaryButton(c, account.Label+" · "+model.Label).Clicked() {
						a.windowsSetupStep(ctx, "account", pick.Key())
					}
				}
			}
		}
	}
}

func (a *App) windowsRoundStep(c *ui.Context, snapshot appstate.Snapshot) {
	w := &a.windows
	if snapshot.Connection != appstate.Connected {
		a.waitLine(c, locales.SetupConnecting())
		return
	}
	ctx := a.context()
	if w.pollingRound {
		firstNote(c, locales.WindowsSetupRoundWaiting())
		return
	}
	if w.roundID != "" || w.err != nil {
		if w.roundFailure != "" && w.roundFailure != "transport" {
			kit.ErrorRow(c, windowsRoundFailure(w.roundFailure))
		}
		if kit.PrimaryButton(c, locales.WindowsSetupRoundSwitch()).Clicked() {
			w.choosingAccount, w.err, w.accountsLoaded = true, nil, false
			return
		}
		if !kit.PrimaryButton(c, locales.WindowsSetupRoundResend()).Clicked() {
			return
		}
		switch firstrun.WindowsRoundAction(w.roundID, w.roundFailure) {
		case "check":
			a.windowsPollRound(ctx, false)
			return
		case "retry":
			a.windowsPollRound(ctx, true)
			return
		}
	} else if !kit.PrimaryButton(c, locales.WindowsSetupRound()).Clicked() {
		return
	}
	if w.status.Marker == "" {
		w.err = locales.NewError("windowsSetupFailed")
		a.log.Error("windows setup round missing marker")
		return
	}
	prompt := locales.WindowsSetupRoundPrompt(w.status.Marker)
	w.busy, w.err, w.roundFailure = true, nil, ""
	a.run(func() {
		a.log.Info("windows setup step", "step", "first-round")
		id, err := a.state.Send(ctx, prompt)
		if err != nil {
			a.log.Error("windows setup step failed", "step", "first-round", "type", fmt.Sprintf("%T", err))
		}
		a.uiUpdate(func() {
			w.roundID, w.err, w.busy = id, err, false
			if err == nil {
				a.windowsPollRound(ctx, false)
			}
		})
		a.stateChanged()
	})
}

func windowsRoundFailure(reason string) string {
	switch reason {
	case "rate-limit":
		return locales.WindowsSetupRoundRateLimited()
	case "auth":
		return locales.WindowsSetupRoundAuthError()
	case "unsupported-model":
		return locales.WindowsSetupRoundUnsupportedModel()
	default:
		return locales.WindowsSetupRoundModelError()
	}
}

func (a *App) windowsPollRound(ctx context.Context, retryTransport bool) {
	w := &a.windows
	if w.pollingRound {
		return
	}
	w.pollingRound, w.err, w.roundFailure = true, nil, ""
	id := w.roundID
	a.run(func() {
		if retryTransport {
			a.state.Retry(ctx, id)
		}
		var transportError string
		poll, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		status, checked := firstrun.WaitWindowsRound(poll, 5*time.Second, func(ctx context.Context) (firstrun.WindowsStatus, error) {
			for _, message := range a.state.Snapshot().Outgoing {
				if message.ClientID == id && message.Failed {
					transportError = message.Error
					return firstrun.WindowsStatus{Failure: "transport"}, nil
				}
			}
			check, stop := context.WithTimeout(ctx, 15*time.Second)
			defer stop()
			return a.windowsSetupCLI(check, "round-status", id)
		})
		if ctx.Err() != nil {
			return
		}
		a.uiUpdate(func() {
			w.pollingRound = false
			if status.Phase == "first-round-complete" {
				w.status = status
				a.selectChat()
				return
			}
			if status.Failure != "" {
				w.roundFailure = status.Failure
				if transportError != "" {
					w.err = errors.New(transportError)
				}
				return
			}
			if checked {
				w.err = locales.NewError("windowsSetupRoundTimeout")
			} else {
				w.err = locales.NewError("windowsSetupRoundStatusUnavailable")
			}
		})
		a.stateChanged()
	})
}
