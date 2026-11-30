package main

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"log/slog"
	"pal/apps/mac/locales"
	"slices"
	"strings"

	"pal/apps/mac/internal/appstate"

	"pal/apps/mac/internal/cloud"
	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/internal/palcli"
)

// This Mac's pal joining the account (design §1.1), moved out of
// cloud_account.go when  added the merged-account check.

type errOtherAccountError struct{}

func (errOtherAccountError) Error() string { return locales.CloudAccountOtherAccount() }

var errOtherAccount error = errOtherAccountError{}

// joinPal brings this Mac's pal into the account: an enrolment code from
// the node that answers, then `pal app cloud join` with Heya's own key
// trusted (design §1.1). A pal already in this account is noted as joined.
func (a *App) joinPal() {
	cs := a.cloud
	if cs == nil || cs.session == nil || cs.joining {
		return
	}
	s := *cs.session
	windows := cs.windows
	if windows {
		connection := a.state.Snapshot()
		if connection.Pairing || (connection.Connection != appstate.Connected && connection.Connection != appstate.Locked) {
			return
		}
		// An old connection can still be live. Only a pairing established
		// for this cloud device can authorize switching the backend.
		creds, err := a.credStore.Load()
		if err != nil || !pairingMatchesSession(creds, &s, true) {
			return
		}
	}
	cs.joining, cs.joinErr, cs.joinStop, cs.joinTry = true, "", false, a.now()
	ctx := a.context()
	nodes := append([]cloud.Node(nil), cs.client.Nodes...)
	a.run(func() {
		var loggers []*slog.Logger
		if windows {
			loggers = append(loggers, a.log)
		}
		palDevice, err := joinPal(ctx, cs.client, s, nodes, windows, loggers...)
		if windows {
			if err != nil {
				a.log.Warn("windows backend enrollment", "result", "failed")
			} else {
				a.log.Info("windows backend enrollment", "result", "ready")
			}
		}
		a.uiUpdate(func() {
			cs.joining = false
			if cs.session == nil || cs.session.Device != s.Device {
				return
			}
			if errors.Is(err, errOtherAccount) {
				// Trying again changes nothing until they leave the other account.
				cs.joinErr, cs.joinStop = keepM1Text("cloudAccountOtherAccount", nil), true
				return
			}
			if err != nil {
				cs.joinErr = keepM1Text("cloudAccountJoinFailed", map[string]any{"error": strings.TrimSuffix(cloud.Describe(err), "。")})
				return
			}
			cs.session.Joined, cs.session.PalDevice = true, palDevice
			_ = cloud.SaveSession(cs.blob, *cs.session)
			a.refreshCloud()
		})
		a.stateChanged()
	})
}

func joinPal(ctx context.Context, client *cloud.Client, s cloud.Session, nodes []cloud.Node, windows bool, loggers ...*slog.Logger) (string, error) {
	state, err := palcli.CloudState(ctx)
	if err != nil {
		return "", err
	}
	replace := ""
	if state.Joined && !state.Revoked {
		if state.Account == s.Account {
			return state.Device, nil
		}
		member, err := accountHasDevice(ctx, client, s, state.Device)
		if member {
			return state.Device, nil
		}
		if !windows {
			return "", errOtherAccount
		}
		if err != nil {
			return "", err
		}
		replace = state.Device
	}
	signer, err := s.Signer()
	if err != nil {
		return "", err
	}
	code, node, err := client.Enroll(ctx, signer)
	if err != nil {
		return "", err
	}
	trust, err := palapi.PublicKeyBase64(&signer.Key.PublicKey)
	if err != nil {
		return "", err
	}
	// The node that gave the code takes pal's claim: it goes first.
	apis := []string{node.API + "?node=" + node.ID}
	for _, n := range nodes {
		if n.ID != node.ID {
			apis = append(apis, n.API+"?node="+n.ID)
		}
	}
	if len(loggers) != 0 {
		loggers[0].Info("windows backend enrollment", "result", "started", "replace", replace != "")
	}
	joined, err := palcli.CloudJoin(ctx, code, trust, apis, replace, s.Account)
	if err == nil && joined.Account != s.Account {
		if member, _ := accountHasDevice(ctx, client, s, joined.Device); !member {
			err = errOtherAccount
		}
	}
	return joined.Device, err
}

// accountHasDevice: pal's device is in s's account although its account ID is
// another: the two accounts were merged, and pal keeps the ID it
// joined with.
func accountHasDevice(ctx context.Context, client *cloud.Client, s cloud.Session, device string) (bool, error) {
	signer, err := s.Signer()
	if err != nil || device == "" {
		return false, err
	}
	devices, err := client.Devices(ctx, signer)
	return err == nil && slices.ContainsFunc(devices, func(d cloud.Device) bool { return d.ID == device }), err
}

// rekeyPairing pairs with this Mac's pal anew under the key just signed in
// with: the old one was removed from the account (key-revoked), and Heya
// signs pal's App API and the cloud with one key (design §2.1; codex-sol
//). The local pairing confirms itself by the key's fingerprint
// (cloudKey hands the new key to it).
func (a *App) rekeyPairing() bool {
	creds, err := a.credStore.Load()
	missing := errors.Is(err, palapi.ErrNoCredentials)
	if err != nil && !(missing && a.cloud.windows) {
		if a.cloud.windows {
			a.log.Warn("windows local pairing recovery", "result", "credentials-unreadable")
		}
		return false
	}
	if err == nil && pairingMatchesSession(creds, a.cloud.session, a.cloud.windows) {
		return false
	}
	ctx := a.context()
	a.run(func() {
		if !missing {
			if err := a.state.Unpair(); err != nil {
				a.log.Error("cloud: unpair to change key", "err", err)
				return
			}
		}
		_ = a.state.AutoPair(ctx, deviceName())
	})
	return true
}

func pairingMatchesSession(creds palapi.Credentials, session *cloud.Session, windows bool) bool {
	return pairingUsesSession(creds, session) ||
		(windows && session != nil && creds.RecoveryCloudDevice != "" && creds.RecoveryCloudDevice == session.Device)
}

func pairingUsesSession(creds palapi.Credentials, session *cloud.Session) bool {
	if session == nil {
		return false
	}
	key, err := creds.Key()
	if err != nil {
		return false
	}
	signer, err := session.Signer()
	return err == nil && key.PublicKey.Equal(&signer.Key.PublicKey)
}

// cloudPairDevice only offers the ID of the session using the very key being paired.
func cloudPairDevice(blob cloud.Blob) func(*ecdsa.PrivateKey) string {
	return func(key *ecdsa.PrivateKey) string {
		session, err := cloud.LoadSession(blob)
		if err != nil || session == nil {
			return ""
		}
		signer, err := session.Signer()
		if err != nil || !key.PublicKey.Equal(&signer.Key.PublicKey) {
			return ""
		}
		return session.Device
	}
}
