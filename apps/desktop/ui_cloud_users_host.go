package main

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/pages/cloudusers"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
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

func (h cloudUsersHost) TrialStates() func(context.Context, *heyaapi.CloudUsers) {
	cs := h.a.cloud
	if cs == nil || cs.session == nil {
		return nil
	}
	signer, err := cs.session.Signer()
	if err != nil {
		return nil
	}
	return func(ctx context.Context, users *heyaapi.CloudUsers) {
		accounts, err := cs.client.AdminAccounts(ctx, signer)
		if err != nil {
			return
		}
		users.Accounts = slices.Clone(users.Accounts)
		byID := make(map[string]cloud.AdminAccount, len(accounts))
		for _, account := range accounts {
			byID[account.Account] = account
		}
		for i := range users.Accounts {
			row := &users.Accounts[i]
			if account, ok := byID[row.ID]; ok {
				row.CanDelete = account.CanDelete
				row.Activated, row.Expired, row.TrialEndsAt = account.Activated, account.Expired, account.TrialEndsAt
				delete(byID, row.ID)
			}
		}
		for _, account := range accounts {
			if _, missing := byID[account.Account]; missing {
				users.Accounts = append(users.Accounts, heyaapi.CloudUser{
					ID: account.Account, Region: account.Region, Activated: account.Activated,
					Expired: account.Expired, TrialEndsAt: account.TrialEndsAt, CanDelete: account.CanDelete,
				})
			}
		}
	}
}

func (h cloudUsersHost) DeleteAccount() func(context.Context, string) ([]string, cloudusers.DeleteOutcome) {
	cs := h.a.cloud
	if cs == nil || cs.session == nil {
		return nil
	}
	signer, err := cs.session.Signer()
	if err != nil {
		return nil
	}
	return func(ctx context.Context, account string) ([]string, cloudusers.DeleteOutcome) {
		deleted, err := cs.client.DeleteAccount(ctx, signer, account)
		return deleted, cloudUserDeleteOutcome(err)
	}
}

func cloudUserDeleteOutcome(err error) cloudusers.DeleteOutcome {
	if err == nil {
		return cloudusers.DeleteSucceeded
	}
	if errors.Is(err, cloud.ErrDeleteUnknown) {
		return cloudusers.DeleteUnknown
	}
	var refusal *cloud.Error
	if errors.As(err, &refusal) {
		switch refusal.Status {
		case http.StatusForbidden:
			return cloudusers.DeleteForbidden
		case http.StatusNotFound:
			return cloudusers.DeleteNotFound
		case http.StatusBadRequest:
			return cloudusers.DeleteInvalid
		}
	}
	return cloudusers.DeleteFailed
}

func (h cloudUsersHost) ConfirmDelete(text func() kit.Question) bool {
	return h.a.askText(text)
}
