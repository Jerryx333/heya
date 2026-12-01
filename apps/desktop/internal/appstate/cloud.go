package appstate

import (
	"context"

	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// The Heya cloud account (heya-relay docs/design/cloud-account.md §2.3,
// decided): devices of the account wait for the owner to let them use
// this Mac, and Heya asks.

type cloudAPI interface {
	CloudPending(ctx context.Context) ([]heyaapi.CloudPending, error)
	CloudAllow(ctx context.Context, device string, accept bool) error
}

// ErrNotConnected: Heya is not paired with heya right now.
var ErrNotConnected error = notConnectedError{}

type notConnectedError struct{}

func (notConnectedError) Error() string { return locales.ActionNotConnected() }

func (s *State) cloud() (cloudAPI, error) {
	api, ok := s.currentAPI().(cloudAPI)
	if !ok || api == nil {
		return nil, ErrNotConnected
	}
	return api, nil
}

// CloudPending lists the account's devices waiting to use this Mac. A heya
// not in a cloud account answers not-found.
func (s *State) CloudPending(ctx context.Context) ([]heyaapi.CloudPending, error) {
	api, err := s.cloud()
	if err != nil {
		return nil, err
	}
	return api.CloudPending(ctx)
}

// CloudAllow lets a waiting device use this Mac, or refuses it.
func (s *State) CloudAllow(ctx context.Context, device string, accept bool) error {
	api, err := s.cloud()
	if err != nil {
		return err
	}
	return api.CloudAllow(ctx, device, accept)
}

// IsNotFound reports whether heya answered 404: no such thing, or a heya
// from before it.
func IsNotFound(err error) bool { return code(err) == "not-found" }
