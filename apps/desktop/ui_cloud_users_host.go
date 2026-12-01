package main

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

type cloudUsersHost struct{ a *App }

func (h cloudUsersHost) Context() context.Context { return h.a.context() }
func (h cloudUsersHost) Run(work func())          { h.a.run(work) }
func (h cloudUsersHost) Update(apply func()) {
	h.a.uiUpdate(apply)
	h.a.stateChanged()
}

func (h cloudUsersHost) Users(ctx context.Context, fresh bool) (heyaapi.CloudUsers, error) {
	return h.a.state.CloudUsers(ctx, fresh)
}

func (h cloudUsersHost) LastUsers(ctx context.Context) (heyaapi.CloudUsers, error) {
	return h.a.state.CloudUsersLast(ctx)
}

func (h cloudUsersHost) Now() time.Time { return h.a.now() }
func (h cloudUsersHost) SignedIn() (string, []string) {
	if h.a.cloud == nil || h.a.cloud.session == nil {
		return "", nil
	}
	session := h.a.cloud.session
	return session.Account, []string{session.Device, session.HeyaDevice}
}

func (h cloudUsersHost) Spinner(c *ui.Context) { h.a.spinner(c) }
func (h cloudUsersHost) RefreshInvites()       { h.a.refreshInvites() }
func (h cloudUsersHost) ReadError(detail string) string {
	return sayM1Text(keepM1Text("cloudUsersReadFailed", map[string]any{"error": detail}))
}
