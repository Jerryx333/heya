package appstate

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type fakePairProcess struct {
	raw  string
	exit chan error
}

func (p *fakePairProcess) PairingString() string { return p.raw }
func (p *fakePairProcess) Wait() error           { return <-p.exit }

func awaitAuto(t *testing.T, s *State, predicate func(Snapshot) bool) Snapshot {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snapshot := s.Snapshot()
		if predicate(snapshot) {
			return snapshot
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("automatic pairing did not reach expected state")
	return Snapshot{}
}

type loadErrorStore struct {
	heyaapi.Store
	err     error
	deletes atomic.Int32
}

func (s *loadErrorStore) Load() (heyaapi.Credentials, error) {
	return heyaapi.Credentials{}, s.err
}

func (s *loadErrorStore) Delete() error {
	s.deletes.Add(1)
	return s.Store.Delete()
}

func TestStartWithoutCredentialsAutoPairs(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	store := &loadErrorStore{Store: heyaapi.NewMemoryStore(), err: fmt.Errorf("load: %w", heyaapi.ErrNoCredentials)}
	var calls atomic.Int32
	s := New(Deps{Store: store, RunPairCLI: func(context.Context, string) (PairProcess, error) {
		calls.Add(1)
		return nil, errors.New("pairing unavailable")
	}})
	s.Start(ctx)
	awaitAuto(t, s, func(x Snapshot) bool { return x.PairingError != "" && !x.Pairing })
	if calls.Load() != 1 {
		t.Fatal("missing credentials did not start automatic pairing")
	}
}

func TestStartUnreadableCredentialsDoesNotPairOrDelete(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	store := &loadErrorStore{Store: heyaapi.NewMemoryStore(), err: errors.New("keychain locked")}
	var calls atomic.Int32
	s := New(Deps{Store: store, RunPairCLI: func(context.Context, string) (PairProcess, error) {
		calls.Add(1)
		return nil, errors.New("pairing unavailable")
	}})
	s.Start(ctx)
	snapshot := awaitAuto(t, s, func(x Snapshot) bool { return x.PairingError != "" && !x.Pairing })
	if snapshot.Connection != Unpaired || snapshot.PairingError != "读不到本机凭据，稍后重试" {
		t.Fatalf("unexpected read failure state: %+v", snapshot)
	}
	if err := s.AutoPair(ctx, "mac-a"); err == nil {
		t.Fatal("retry ignored unreadable credentials")
	}
	if calls.Load() != 0 || store.deletes.Load() != 0 {
		t.Fatal("unreadable credentials triggered pairing or deletion")
	}
}

func TestAutoPairKeyAndSingleFlight(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	raw := "heyaapp:1:" + pairingPayload(t)
	p := &fakePairProcess{raw: raw, exit: make(chan error, 1)}
	store := heyaapi.NewMemoryStore()
	api := &fakeAPI{meStatus: "active", pairReply: heyaapi.PairResponse{DeviceID: "device"}}
	var keys, calls atomic.Int32
	var cliFinger string
	var claimedKey *ecdsa.PrivateKey
	s := New(Deps{Store: store, DeviceName: func() string { return "mac-a" },
		GenerateKey: func() (*ecdsa.PrivateKey, error) { keys.Add(1); return heyaapi.GenerateKey() },
	})
	// Capture the CLI argument and the signer used by the claim API.
	s.deps.RunPairCLI = func(_ context.Context, f string) (PairProcess, error) { calls.Add(1); cliFinger = f; return p, nil }
	s.deps.NewClient = func(_ string, signer *heyaapi.Signer) (API, error) {
		if signer.DeviceID == "" {
			claimedKey = signer.Key
		}
		return api, nil
	}
	s.Start(ctx)
	awaitAuto(t, s, func(x Snapshot) bool { return x.Connection == Connected })
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { _ = s.AutoPair(ctx, "mac-a") })
	}
	wg.Wait()
	if keys.Load() != 1 || calls.Load() != 1 {
		t.Fatal("pairing generated multiple keys or commands")
	}
	finger, err := heyaapi.Fingerprint(&claimedKey.PublicKey)
	if err != nil || finger != cliFinger {
		t.Fatal("CLI and claim fingerprints differ")
	}
	saved, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	key, err := heyaapi.ParsePrivateKey(saved.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	savedFinger, _ := heyaapi.Fingerprint(&key.PublicKey)
	if savedFinger != finger {
		t.Fatal("saved key differs from claimed key")
	}
	p.exit <- nil
	awaitAuto(t, s, func(x Snapshot) bool { return !x.Pairing })
}

func TestAutoPairFailureDeletesPendingCredentials(t *testing.T) {
	for _, reason := range []string{"exit status 1：未确认", "heyaapp:1:do-not-display"} {
		t.Run("failure", func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			raw := "heyaapp:1:" + pairingPayload(t)
			p := &fakePairProcess{raw: raw, exit: make(chan error, 1)}
			store := heyaapi.NewMemoryStore()
			api := &fakeAPI{pairReply: heyaapi.PairResponse{DeviceID: "device"}}
			s := New(Deps{Store: store, NewClient: func(string, *heyaapi.Signer) (API, error) { return api, nil }, RunPairCLI: func(context.Context, string) (PairProcess, error) { return p, nil }, PollInterval: time.Hour})
			if err := s.AutoPair(ctx, "mac-a"); err != nil {
				t.Fatal("claim failed")
			}
			p.exit <- errors.New(reason)
			snapshot := awaitAuto(t, s, func(x Snapshot) bool { return x.Connection == Unpaired && x.PairingError != "" })
			if _, err := store.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) {
				t.Fatal("pending credentials retained")
			}
			text := fmt.Sprintf("%+v", snapshot)
			if strings.Contains(text, "heyaapp:") || strings.Contains(text, raw) {
				t.Fatal("pairing secret leaked")
			}
		})
	}
}

func TestAutoPairLaunchErrorDoesNotLeak(t *testing.T) {
	s := New(Deps{Store: heyaapi.NewMemoryStore(), RunPairCLI: func(context.Context, string) (PairProcess, error) { return nil, errors.New("heyaapp:1:secret") }})
	err := s.AutoPair(context.Background(), "mac-a")
	if err == nil || strings.Contains(err.Error(), "heyaapp:") || strings.Contains(fmt.Sprint(s.Snapshot()), "heyaapp:") {
		t.Fatal("unsafe pairing error")
	}
}

type savedPairingProcess struct {
	ctx       context.Context
	raw       string
	ack       chan struct{}
	decisions *[]bool
}

func (p *savedPairingProcess) PairingString() string { return p.raw }
func (p *savedPairingProcess) ConfirmPairing(saved bool) error {
	*p.decisions = append(*p.decisions, saved)
	close(p.ack)
	return nil
}
func (p *savedPairingProcess) Wait() error {
	select {
	case <-p.ack:
		return nil
	case <-p.ctx.Done():
		return p.ctx.Err()
	}
}

type failingSaveStore struct{ *heyaapi.MemoryStore }

func (s failingSaveStore) Save(heyaapi.Credentials) error { return errors.New("injected save failure") }

func TestAutoPairAbortsWindowsFallbackWhenSavingCredentialsFails(t *testing.T) {
	key, err := heyaapi.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	raw := "heyaapp:1:" + pairingPayload(t)
	rejected := &fakeAPI{pairErr: &heyaapi.Error{Status: 410, Code: "pairing-invalid"}}
	claimed := &fakeAPI{pairReply: heyaapi.PairResponse{DeviceID: "fallback-device"}}
	var decisions []bool
	var attempts int
	s := New(Deps{
		Store:           failingSaveStore{heyaapi.NewMemoryStore()},
		GenerateKey:     func() (*ecdsa.PrivateKey, error) { return key, nil },
		CloudPairDevice: func(*ecdsa.PrivateKey) string { return "signed-in-cloud-device" },
		RunPairCLI: func(ctx context.Context, _ string) (PairProcess, error) {
			attempts++
			return &savedPairingProcess{ctx: ctx, raw: raw, ack: make(chan struct{}), decisions: &decisions}, nil
		},
		NewClient: func(string, *heyaapi.Signer) (API, error) {
			if attempts%2 == 1 {
				return rejected, nil
			}
			return claimed, nil
		},
	})
	for i := 0; i < 2; i++ {
		if err := s.AutoPair(t.Context(), "windows"); err == nil {
			t.Fatal("expected the credential save error")
		}
	}
	if attempts != 4 || !slices.Equal(decisions, []bool{false, false, false, false}) {
		t.Fatalf("fallback was not discarded after each failure: attempts=%d decisions=%v", attempts, decisions)
	}
}
