package appstate

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"unicode/utf8"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// AutoPair claims using the exact key whose fingerprint the local CLI confirms.
// The single-flight guard lasts until the child exits, including confirmation.
func (s *State) AutoPair(ctx context.Context, deviceName string) error {
	// Retry buttons also enter here: a read failure must never reach the
	// pairing cleanup that deletes pending credentials.
	if _, err := s.deps.Store.Load(); err != nil && !errors.Is(err, heyaapi.ErrNoCredentials) {
		s.mu.Lock()
		s.pairingError = locales.Message("startCredentialsUnreadable")
		s.mu.Unlock()
		s.setConnection(Unpaired, "")
		return errors.New(locales.StartCredentialsUnreadable())
	}
	s.mu.Lock()
	if s.autoRunning {
		s.mu.Unlock()
		return nil
	}
	s.autoRunning = true
	if s.base == nil {
		s.base = ctx
	}
	s.autoID++
	id := s.autoID
	child, cancel := context.WithCancel(ctx)
	s.autoCancel = cancel
	s.pairing, s.pairingError = true, ""
	s.connection, s.note = Unpaired, ""
	s.mu.Unlock()
	s.changed()
	if s.deps.CloudPairDevice != nil {
		s.deps.Log.Info("windows local pairing", "result", "started")
	}
	finish := func(err error) {
		s.mu.Lock()
		if s.autoID != id {
			s.autoRunning = false
			s.mu.Unlock()
			return
		}
		s.autoRunning, s.pairing = false, false
		s.autoCancel = nil
		if err != nil {
			message := locales.Message("stateMacUnconfirmed")
			if runtime.GOOS == "windows" {
				message = keepError("describePairing", err)
			} else if !strings.Contains(err.Error(), "heyaapp:") {
				message = locales.Message("stateMacUnconfirmedDetail", err.Error())
			}
			s.pairingError = message
			if s.connection == WaitingForOwner || s.connection == Unpaired || s.connection == Reconnecting {
				if s.cancel != nil {
					s.cancel()
				}
				s.api, s.kept = nil, keptTasks{}
				s.connection = Unpaired
				s.deviceName, s.finger, s.baseURL = "", "", ""
				if deleteErr := s.deps.Store.Delete(); deleteErr != nil {
					s.pairingError = locales.Message("stateCredentialsDeleteError", s.pairingError)
				}
			}
		}
		s.mu.Unlock()
		if s.deps.CloudPairDevice != nil {
			if err != nil {
				s.deps.Log.Warn("windows local pairing", "result", "failed", "type", fmt.Sprintf("%T", err))
			} else {
				s.deps.Log.Info("windows local pairing", "result", "confirmed")
			}
		}
		s.changed()
	}
	complete := func(err error) {
		finish(err)
		cancel()
	}
	fail := func(err error) error {
		cancel()
		safe := errors.New(locales.StateConnectionFailed())
		if !strings.Contains(err.Error(), "heyaapp:") {
			safe = errors.New(err.Error())
		}
		if runtime.GOOS == "windows" {
			finish(err)
			return errors.New(describePairing(err))
		}
		finish(safe)
		return safe
	}
	if utf8.RuneCountInString(deviceName) < 1 || utf8.RuneCountInString(deviceName) > 40 {
		return fail(errors.New(locales.StateDeviceNameInvalid()))
	}
	key, err := s.deps.GenerateKey()
	if err != nil {
		return fail(err)
	}
	err = s.autoPairClaim(child, deviceName, key, "", complete)
	var failure *heyaapi.Error
	if s.deps.CloudPairDevice != nil && errors.As(err, &failure) &&
		((failure.Status == 410 && failure.Code == "pairing-invalid") ||
			(failure.Status == 403 && failure.Code == "revoked")) {
		if cloudDevice := s.deps.CloudPairDevice(key); cloudDevice != "" && child.Err() == nil {
			key, err = heyaapi.GenerateKey()
			if err == nil {
				s.deps.Log.Info("windows local pairing key", "result", "replaced", "status", failure.Status)
				err = s.autoPairClaim(child, deviceName, key, cloudDevice, complete)
			} else {
				s.deps.Log.Warn("windows local pairing key", "result", "generation-failed")
			}
		}
	}
	if err != nil {
		return fail(err)
	}
	return nil
}

// Each key gets its own CLI invitation and fingerprint confirmation.
func (s *State) autoPairClaim(ctx context.Context, deviceName string, key *ecdsa.PrivateKey, recoveryCloudDevice string, finish func(error)) error {
	fingerprint, err := heyaapi.Fingerprint(&key.PublicKey)
	if err != nil {
		return err
	}
	child, cancel := context.WithCancel(ctx)
	process, err := s.deps.RunPairCLI(child, fingerprint)
	if err != nil {
		cancel()
		return err
	}
	rosterDevice := false
	pairing, err := heyaapi.ParsePairing(process.PairingString(), s.now())
	if err == nil {
		var response heyaapi.PairResponse
		response, rosterDevice, err = s.claimPairing(child, &pairing, deviceName, key, s.deps.CloudPairDevice)
		if err == nil {
			err = s.usePairing(child, pairing, deviceName, key, response, recoveryCloudDevice)
		}
	}
	// Test doubles and legacy callers can still use an immediately confirming
	// process. The Windows engine waits for the result of the credential save.
	if confirmer, ok := process.(interface{ ConfirmPairing(bool) error }); ok && s.deps.CloudPairDevice != nil {
		confirmErr := confirmer.ConfirmPairing(err == nil && !rosterDevice)
		if err == nil && !rosterDevice {
			err = confirmErr
		}
		if err != nil {
			_ = process.Wait()
			cancel()
			return err
		}
	}
	if err != nil {
		cancel()
		_ = process.Wait()
		return err
	}
	go func() {
		defer cancel()
		if rosterDevice {
			cancel()
			_ = process.Wait()
			finish(nil)
			return
		}
		finish(process.Wait())
	}()
	return nil
}
