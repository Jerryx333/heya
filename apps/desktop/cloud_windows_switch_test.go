package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/heyacli"
)

type switchPairProcess struct {
	ctx           context.Context
	raw           string
	waitForCancel bool
}

func (p switchPairProcess) PairingString() string { return p.raw }
func (p switchPairProcess) Wait() error {
	if p.waitForCancel {
		<-p.ctx.Done()
		return p.ctx.Err()
	}
	return nil
}

func TestWindowsDeviceCodeAndRevokedKeyRecoverLocalPairing(t *testing.T) {
	for _, scenario := range []string{"missing-credentials", "old-account", "same-account-roster-race", "revoked-local-key"} {
		t.Run(scenario, func(t *testing.T) {
			same := scenario == "same-account-roster-race"
			recoverLocal := scenario == "revoked-local-key"
			node := newFakeNode(t, "cn", "email")
			const cloudDevice = "d_1"
			blob := &cloud.MemoryBlob{}
			store := heyaapi.NewMemoryStore()
			oldKey, _ := heyaapi.GenerateKey()
			oldDER, _ := heyaapi.MarshalPrivateKey(oldKey)
			const url = "http://127.0.0.1:8790"
			if scenario != "missing-credentials" {
				if err := store.Save(heyaapi.Credentials{URL: url, DeviceID: "old-pair", PrivateKey: oldDER}); err != nil {
					t.Fatal(err)
				}
			}
			oldAPI := &testAPI{meErr: &heyaapi.Error{Status: 403, Code: "revoked"}}
			api := &testAPI{}
			localID := "new-local"
			if same {
				// The same account's roster beat the local invite and installed the key.
				localID = cloudDevice
				api.pairErr = &heyaapi.Error{Status: 410, Code: "pairing-invalid"}
			}
			api.pairOut.DeviceID = localID
			var cliFingers []string
			rejected := &testAPI{pairErr: &heyaapi.Error{Status: 410, Code: "pairing-invalid"}, meErr: &heyaapi.Error{Status: 403, Code: "revoked"}}
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			a := newAppWith(appstate.Deps{
				Store: store, GenerateKey: cloudKey(blob), CloudPairDevice: cloudPairDevice(blob),
				RunPairCLI: func(child context.Context, fingerprint string) (appstate.PairProcess, error) {
					cliFingers = append(cliFingers, fingerprint)
					api.me = heyaapi.MeResponse{DeviceID: localID, Status: "active", Fingerprint: fingerprint}
					payload := fmt.Sprintf(`{"url":%q,"code":"abcdefghijklmnopqrstuvwx","exp":%d}`, url, time.Now().Add(time.Minute).UnixMilli())
					return switchPairProcess{ctx: child, raw: "heyaapp:1:" + base64.RawURLEncoding.EncodeToString([]byte(payload)), waitForCancel: same || (recoverLocal && len(cliFingers) == 1)}, nil
				},
				NewClient: func(_ string, signer *heyaapi.Signer) (appstate.API, error) {
					if signer.DeviceID == "old-pair" {
						return oldAPI, nil
					}
					if recoverLocal && len(cliFingers) == 1 {
						return rejected, nil
					}
					if signer.DeviceID != "" && signer.DeviceID != localID {
						return nil, errors.New("wrong local device")
					}
					return api, nil
				},
			})
			a.ctx = ctx
			a.dispatch = func(f func()) { f() }
			a.cloud = newCloudStateFor([]cloud.Node{node.node()}, blob, "cn")
			a.cloud.windows = true
			a.cloud.note = keepM1Text("cloudAccountSignedOut", nil)
			if scenario != "missing-credentials" {
				a.state.Start(ctx)
				waitFor(t, func() bool { return a.state.Snapshot().Connection == appstate.Revoked })
			}

			oldAccount, account := "u_old", "u_ann"
			if same {
				oldAccount = account
			}
			if recoverLocal {
				// A saved cloud sign-in can remain valid even though heya
				// has permanently revoked that key in its local roster.
				node.devices = []cloud.Device{{ID: cloudDevice, Kind: "client"}}
				a.cloud.session = &cloud.Session{Account: account, Device: cloudDevice, Key: oldDER}
				if err := cloud.SaveSession(blob, *a.cloud.session); err != nil {
					t.Fatal(err)
				}
				if err := a.state.AutoPair(ctx, "Desktop"); err != nil {
					t.Fatal(err)
				}
			} else {
				a.startCodeSignIn()
				if !slices.Contains(node.called(), "POST /v1/auth/device/poll") {
					t.Fatal("device-code login did not poll for approval")
				}
			}
			waitFor(t, func() bool {
				state := a.state.Snapshot()
				return state.Connection == appstate.Connected && !state.Pairing
			})
			creds, err := store.Load()
			if err != nil || creds.DeviceID != localID || !pairingMatchesSession(creds, a.cloud.session, true) {
				t.Fatalf("local pairing and cloud session disagree: %v", err)
			}
			localKey, err := creds.Key()
			if err != nil || oldKey.PublicKey.Equal(&localKey.PublicKey) {
				t.Fatal("local pairing reused the revoked key")
			}
			fingerprint, _ := heyaapi.Fingerprint(&localKey.PublicKey)
			cloudSigner, err := a.cloud.session.Signer()
			if err != nil {
				t.Fatal(err)
			}
			sessionFinger, _ := heyaapi.Fingerprint(&cloudSigner.Key.PublicKey)
			wantFingers := []string{sessionFinger}
			if recoverLocal {
				wantFingers = append(wantFingers, fingerprint)
				if pairingMatchesSession(creds, &cloud.Session{Device: "another-device"}, true) {
					t.Fatal("recovered pairing can authorize an unrelated cloud session")
				}
			}
			if !slices.Equal(cliFingers, wantFingers) || cliFingers[len(cliFingers)-1] != fingerprint {
				t.Fatal("CLI confirmed a different fingerprint")
			}

			before := heyacli.RunCloud
			defer func() { heyacli.RunCloud = before }()
			var commands []string
			heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
				commands = append(commands, args[0])
				if args[0] == "status" {
					return fmt.Appendf(nil, `{"joined":true,"account":%q,"device":"d_host_old"}`, oldAccount), nil
				}
				public, _ := heyaapi.PublicKeyBase64(&cloudSigner.Key.PublicKey)
				want := []string{"join", "ENROLLCODE", "--trust", public, "--replace-device", "d_host_old", "--expect-account", account, "--api", node.srv.URL + "?node=cn"}
				if !slices.Equal(args, want) {
					t.Error("join did not use the confirmed desktop key and expected identities")
				}
				node.mu.Lock()
				node.devices = append(node.devices, cloud.Device{ID: "d_host_new", Kind: "host"})
				node.mu.Unlock()
				return fmt.Appendf(nil, `{"account":%q,"device":"d_host_new"}`, account), nil
			}
			if same {
				node.mu.Lock()
				node.devices = append(node.devices, cloud.Device{ID: "d_host_old", Kind: "host"})
				node.mu.Unlock()
			}
			a.cloudTick(ctx, a.state.Snapshot())
			want := []string{"status", "join"}
			host := "d_host_new"
			if same {
				want, host = []string{"status"}, "d_host_old"
			}
			if !slices.Equal(commands, want) || !a.cloud.session.Joined || a.cloud.session.HeyaDevice != host {
				t.Fatalf("backend join did not finish: %v", commands)
			}
		})
	}
}

func TestCloudRefreshFromOldSessionCannotChangeNewSession(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		t.Run(fmt.Sprint("revoked=", revoked), func(t *testing.T) {
			node := newFakeNode(t, "cn", "email")
			if !revoked {
				node.devices = append(node.devices, cloud.Device{ID: "old-device"})
			}
			key, err := heyaapi.GenerateKey()
			if err != nil {
				t.Fatal(err)
			}
			der, err := heyaapi.MarshalPrivateKey(key)
			if err != nil {
				t.Fatal(err)
			}
			blob := &cloud.MemoryBlob{}
			a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
			a.cloud = newCloudStateFor([]cloud.Node{node.node()}, blob, "cn")
			a.cloud.session = &cloud.Session{Account: "old-account", Device: "old-device", Key: der}
			var queue []func()
			a.dispatch = func(run func()) { queue = append(queue, run) }
			a.refreshCloud()
			if len(queue) != 1 {
				t.Fatal("old refresh was not scheduled")
			}
			next := &cloud.Session{Account: "new-account", Device: "new-device", Key: der}
			if err := cloud.SaveSession(blob, *next); err != nil {
				t.Fatal(err)
			}
			a.cloud.session = next
			a.cloud.devices = []cloud.Device{{ID: next.Device}}
			queue[0]()
			persisted, err := cloud.LoadSession(blob)
			if err != nil || persisted == nil || persisted.Device != next.Device {
				t.Fatalf("new session file lost: session=%v err=%v", persisted, err)
			}
			if a.cloud.session != next || len(a.cloud.devices) != 1 || a.cloud.devices[0].ID != next.Device {
				t.Fatal("old response changed the current session or device list")
			}
		})
	}
}
