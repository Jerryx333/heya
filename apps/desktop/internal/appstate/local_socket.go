package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
)

func useLocalSocket(api API, socket, instance string) error {
	client, ok := api.(*heyaapi.Client)
	if !ok {
		return errors.New("heyaapi: client does not support a local socket")
	}
	return client.UseLocalSocket(socket, instance)
}

func (s *State) learnLocalSocket(ctx context.Context, api API, me heyaapi.MeResponse) bool {
	if me.LocalSocket == "" || me.LocalInstance == "" {
		return false
	}
	credentials, err := s.deps.Store.Load()
	if err != nil || credentials.Socket != "" || credentials.Route == heyaapi.RouteRelay ||
		!heyaapi.LocalSocketOrigin(credentials.URL) {
		return false
	}
	if err := heyaapi.VerifyLocalSocket(ctx, credentials.URL, me.LocalSocket, me.LocalInstance); err != nil {
		s.deps.Log.Warn("local socket verification failed", "error", err)
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.api != api || ctx.Err() != nil {
		return false
	}
	current, err := s.deps.Store.Load()
	if err != nil || current.URL != credentials.URL || current.DeviceID != credentials.DeviceID ||
		current.Route != credentials.Route || current.Socket != "" {
		return false
	}
	current.Socket, current.Instance = me.LocalSocket, me.LocalInstance
	replacement, err := s.clientFor(current)
	if err != nil {
		s.deps.Log.Warn("local socket client could not be built", "error", err)
		return false
	}
	if err := s.deps.Store.Save(current); err != nil {
		s.deps.Log.Warn("local socket binding could not be saved")
		return false
	}
	s.api = replacement
	return true
}

func prepareLocalPairing(ctx context.Context, api API, pairing *heyaapi.Pairing) error {
	if pairing.Socket == "" || !heyaapi.LocalSocketSupported() {
		pairing.Socket, pairing.Instance = "", ""
		return nil
	}
	if err := heyaapi.VerifyLocalSocket(ctx, pairing.URL, pairing.Socket, pairing.Instance); err != nil {
		return err
	}
	return useLocalSocket(api, pairing.Socket, pairing.Instance)
}
