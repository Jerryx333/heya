package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"reflect"

	"heya/apps/desktop/internal/heyaapi"
)

// RefreshSeatStatus reads GET /api/seats/status for the seats page and its
// row in the left column. A failure keeps what it had.
func (s *State) RefreshSeatStatus(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	status, err := api.SeatStatus(ctx)
	if err != nil || ctx.Err() != nil {
		return
	}
	s.applySeatStatus(status)
}

// applySeatStatus takes a seat status read or pushed in a seat-status frame.
func (s *State) applySeatStatus(status heyaapi.SeatStatusResponse) {
	s.mu.Lock()
	same := s.seatStatus != nil && reflect.DeepEqual(*s.seatStatus, status)
	s.seatStatus = &status
	s.mu.Unlock()
	if !same {
		s.changed()
	}
}

// SetSeatModel sets a seat's model and tier, then reads the seats again so
// the page, the main chat and new tasks show it. It goes in the same one-at-a-time
// line as the switches.
func (s *State) SetSeatModel(ctx context.Context, name, model, effort string) {
	s.switching(ctx, name, func(api API) error {
		_, err := api.SetSeatModel(ctx, name, model, effort)
		return err
	})
	s.RefreshSeats(ctx)
	s.RefreshTeam(ctx)
}

// SwitchDispatch turns dispatch off for a span (midnight, 2h, forever) or,
// with off false, back on.
func (s *State) SwitchDispatch(ctx context.Context, off bool, span string) {
	s.switching(ctx, "dispatch", func(api API) error {
		_, err := api.SetDispatch(ctx, off, span)
		return err
	})
}

func (s *State) switching(ctx context.Context, what string, call func(API) error) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	s.mu.Lock()
	if s.seatSwitching != "" {
		s.mu.Unlock()
		return
	}
	s.seatSwitching, s.seatError = what, ""
	s.mu.Unlock()
	s.changed()
	err := call(api)
	s.mu.Lock()
	s.seatSwitching = ""
	if err != nil {
		s.seatError = keepError("describeSwitch", err)
	}
	s.mu.Unlock()
	s.changed()
	s.RefreshSeatStatus(ctx)
}

// describeSwitch says why a switch did not happen.
func describeSwitch(err error) string {
	var failure *heyaapi.Error
	if errors.As(err, &failure) {
		switch failure.Code {
		case "aiw-config":
			return locales.SeatsConfigFailed()
		case "aiw-state":
			return locales.SeatsStateFailed()
		case "seat-switch":
			return locales.SeatsUnmanaged()
		case "seat-model":
			return locales.SeatsNoModels()
		case "model-sync":
			return locales.SeatsModelUnconfirmed()
		case "seat-busy":
			return locales.SeatsModelSaving()
		case "model", "effort":
			return locales.SeatsModelUnknown()
		}
	}
	return describe(err)
}
