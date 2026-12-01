package appstate

import (
	"context"
	"errors"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Start reads local credentials before connecting or starting automatic pairing.
func (s *State) Start(ctx context.Context) {
	s.mu.Lock()
	s.base = ctx
	s.mu.Unlock()

	credentials, err := s.deps.Store.Load()
	if err != nil {
		if errors.Is(err, heyaapi.ErrNoCredentials) {
			s.setConnection(Unpaired, "")
			go func() { _ = s.AutoPair(ctx, s.deps.DeviceName()) }()
		} else {
			s.mu.Lock()
			s.pairingError = locales.Message("startCredentialsUnreadable")
			s.mu.Unlock()
			s.setConnection(Unpaired, "")
		}
		return
	}
	api, err := s.clientFor(credentials)
	if err != nil {
		s.setConnection(Unpaired, "")
		go func() { _ = s.AutoPair(ctx, s.deps.DeviceName()) }()
		return
	}
	s.mu.Lock()
	s.api, s.kept = api, keptTasks{}
	s.review = reviewState{}
	s.highlights = highlightsState{}
	s.deviceName = ""
	s.baseURL = credentials.URL
	s.connection = Connecting
	s.note = ""
	s.mu.Unlock()
	s.noteRoute(credentials)
	s.connect()
}

// clientFor builds the API for stored credentials.
func (s *State) clientFor(credentials heyaapi.Credentials) (API, error) {
	signer, err := credentials.Signer()
	if err != nil {
		return nil, err
	}
	api, err := s.deps.NewClient(credentials.URL, signer)
	if err != nil {
		return nil, err
	}
	// Through the Heya relay when chosen: the same requests, signed alike.
	if credentials.Route == heyaapi.RouteRelay {
		if client, ok := api.(*heyaapi.Client); ok {
			if credentials.Relay == nil || !credentials.Relay.Valid() {
				return nil, errors.New(locales.StateRelayMissing())
			}
			transport := credentials.Relay.Transport()
			if notify := s.deps.RelayActivationRequired; notify != nil {
				transport.OnActivationRequired = func(started time.Time) {
					s.mu.Lock()
					current := s.api == api
					s.mu.Unlock()
					if current {
						notify(started)
					}
				}
			}
			client.UseTransport(transport)
		}
	} else if heyaapi.LocalSocketSupported() && credentials.Socket != "" {
		if err := useLocalSocket(api, credentials.Socket, credentials.Instance); err != nil {
			return nil, err
		}
	}
	return api, nil
}

type relayReader interface {
	Relay(context.Context) (*heyaapi.RelayInfo, error)
}

// learnRelay keeps heya's relay details once connected, so a device paired
// before the relay can switch to it without pairing again.
func (s *State) learnRelay(ctx context.Context, api API) {
	reader, ok := api.(relayReader)
	if !ok {
		return
	}
	credentials, err := s.deps.Store.Load()
	if err != nil || (credentials.Relay != nil && credentials.Relay.Valid()) {
		return
	}
	info, err := reader.Relay(ctx)
	if err != nil || info == nil || ctx.Err() != nil {
		return
	}
	s.mu.Lock()
	current, err := s.deps.Store.Load()
	if err != nil || ctx.Err() != nil || s.api != api || current.DeviceID != credentials.DeviceID {
		s.mu.Unlock()
		return
	}
	current.Relay = info
	saved := s.deps.Store.Save(current) == nil
	s.mu.Unlock()
	if saved {
		s.noteRoute(current)
	}
}

// noteRoute copies what the snapshot shows of the stored route.
func (s *State) noteRoute(credentials heyaapi.Credentials) {
	known := credentials.Relay != nil && credentials.Relay.Valid()
	s.mu.Lock()
	s.relayKnown, s.viaRelay = known, known && credentials.Route == heyaapi.RouteRelay
	s.mu.Unlock()
	s.changed()
}

// SetRoute switches between the pairing address and the relay, then reconnects.
func (s *State) SetRoute(route string) error {
	s.mu.Lock()
	credentials, err := s.deps.Store.Load()
	if err != nil {
		s.mu.Unlock()
		return err
	}
	if route == heyaapi.RouteRelay && (credentials.Relay == nil || !credentials.Relay.Valid()) {
		s.mu.Unlock()
		return errors.New(locales.StateRelayMissing())
	}
	if credentials.Route == route {
		s.mu.Unlock()
		return nil
	}
	credentials.Route = route
	api, err := s.clientFor(credentials)
	if err != nil {
		s.mu.Unlock()
		return err
	}
	if err := s.deps.Store.Save(credentials); err != nil {
		s.mu.Unlock()
		return err
	}
	s.api = api
	s.connection = Connecting
	s.mu.Unlock()
	s.deps.Log.Info("route", "relay", route == heyaapi.RouteRelay)
	s.noteRoute(credentials)
	s.connect()
	return nil
}

// RetryRelay resumes the existing paired route after cloud activation.
func (s *State) RetryRelay() {
	s.mu.Lock()
	retry := s.api != nil && s.viaRelay
	s.mu.Unlock()
	if retry {
		s.connect()
	}
}
