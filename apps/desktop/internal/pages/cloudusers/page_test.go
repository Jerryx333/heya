package cloudusers

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The account and the Mac this Heya is signed in to are marked and come first.
func TestCloudUserRowsSelf(t *testing.T) {
	now := time.Date(2026, 11, 11, 18, 0, 0, 0, time.Local)
	seen := now.Add(-time.Hour)
	rows := cloudUserRows([]heyaapi.CloudUser{
		{ID: "u_a", Identities: []string{"z***@x.com", "google: Z***@x.com"}, Devices: []heyaapi.CloudUserDevice{{ID: "d_1", Name: "A", LastSeen: &seen}}},
		{ID: "u_b", Identities: []string{"github: me"}, Devices: []heyaapi.CloudUserDevice{{ID: "d_2", Kind: "host", Name: "B"}, {ID: "d_3", Name: "C"}}},
	}, "u_b", []string{"d_x", "d_2"})
	if len(rows) != 2 || !rows[0].self || rows[0].title != "me" || rows[1].self {
		t.Fatalf("rows %+v", rows)
	}
	if rows[1].title != "z***@x.com" || !slices.Equal(rows[1].signIn, []string{"邮箱登录", "Google 登录"}) {
		t.Fatalf("同一个邮箱两种登法：%q %v", rows[1].title, rows[1].signIn)
	}
	if d := rows[0].devices; len(d) != 2 || !d[0].self || d[0].kind != "Mac" || !d[0].host || d[1].self {
		t.Fatalf("devices %+v", rows[0].devices)
	}
}

func TestAgoText(t *testing.T) {
	now := time.Date(2026, 11, 10, 18, 0, 0, 0, time.Local)
	for _, c := range []struct {
		at   time.Time
		want string
	}{{now.Add(-time.Minute), "刚刚"}, {now.Add(-30 * time.Minute), "30 分钟前"}, {now.Add(-5 * time.Hour), "今天 13:00"}, {now.AddDate(-1, 0, 0), "11-10 18:00"}} {
		if got := agoText(c.at, now); got != c.want {
			t.Errorf("%v: %q, want %q", c.at, got, c.want)
		}
	}
}

func TestAndroidDevicePresentation(t *testing.T) {
	for _, lang := range []string{"zh-Hans", "en"} {
		t.Run(lang, func(t *testing.T) {
			i18n.SetLocaleFunc(func() string { return lang })
			t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
			live, removed := foldUserDevices([]heyaapi.CloudUserDevice{{ID: "phone", Kind: "client", Platform: "android", Name: "Pixel"}}, nil)
			if len(live) != 1 || live[0].kind != "Android" || live[0].host || len(removed) != 0 {
				t.Errorf("foldUserDevices = %+v, %v", live, removed)
			}
		})
	}
}

type deleteTestHost struct {
	Host
	pending   []func()
	confirm   bool
	requests  int
	fresh     int
	readErr   error
	signedIn  string
	deleteErr DeleteOutcome
}

func (h *deleteTestHost) Context() context.Context     { return context.Background() }
func (h *deleteTestHost) Run(work func())              { h.pending = append(h.pending, work) }
func (h *deleteTestHost) Update(apply func())          { apply() }
func (h *deleteTestHost) SignedIn() (string, []string) { return h.signedIn, nil }
func (h *deleteTestHost) Now() time.Time               { return time.Time{} }
func (h *deleteTestHost) Spinner(*ui.Context)          {}
func (h *deleteTestHost) TrialStates() func(context.Context, *heyaapi.CloudUsers) {
	return func(_ context.Context, users *heyaapi.CloudUsers) {
		users.Accounts[0].CanDelete = true
	}
}
func (h *deleteTestHost) Users(_ context.Context, fresh bool) (heyaapi.CloudUsers, error) {
	if fresh {
		h.fresh++
	}
	return heyaapi.CloudUsers{Accounts: []heyaapi.CloudUser{{ID: "u_target"}, {ID: "u_merged"}, {ID: "u_other"}}}, h.readErr
}
func (h *deleteTestHost) ConfirmDelete(func() kit.Question) bool { return h.confirm }
func (h *deleteTestHost) DeleteAccount() func(context.Context, string) ([]string, DeleteOutcome) {
	return func(context.Context, string) ([]string, DeleteOutcome) {
		h.requests++
		if h.deleteErr != DeleteSucceeded {
			return nil, h.deleteErr
		}
		return []string{"u_target", "u_merged"}, DeleteSucceeded
	}
}
func (h *deleteTestHost) next() {
	work := h.pending[0]
	h.pending = h.pending[1:]
	work()
}

func TestCloudUsersDeleteButton(t *testing.T) {
	for _, tc := range []struct {
		payload string
		visible bool
	}{
		{`{"id":"u_target","can_delete":true}`, true},
		{`{"id":"u_target","can_delete":false}`, false},
		{`{"id":"u_target"}`, false},
	} {
		var account heyaapi.CloudUser
		if err := json.Unmarshal([]byte(tc.payload), &account); err != nil {
			t.Fatal(err)
		}
		page := New(&deleteTestHost{signedIn: "u_admin"})
		page.deleteOwner = "u_admin"
		page.data = &heyaapi.CloudUsers{Accounts: []heyaapi.CloudUser{account}}
		tt := ui.NewTester(page.View, 800, 500)
		if err := tt.Click(locales.CloudUsersDelete()); (err == nil) != tc.visible {
			t.Errorf("%s: click error = %v, visible = %v", tc.payload, err, tc.visible)
		}
	}
}

func TestCloudUsersDeleteCancelAndRefresh(t *testing.T) {
	host := &deleteTestHost{}
	page := New(host)
	page.data = &heyaapi.CloudUsers{Accounts: []heyaapi.CloudUser{{ID: "u_target", CanDelete: true}, {ID: "u_merged"}, {ID: "u_other"}}}
	row := cloudUserRows(page.data.Accounts[:1], "u_admin", nil)[0]
	page.deleteAccount(row)
	host.next()
	if host.requests != 0 || len(host.pending) != 0 || page.deleting {
		t.Fatal("cancel should leave the list in place without a request")
	}

	host.confirm = true
	host.readErr = errors.New("offline")
	page.Refresh(true)
	page.deleteAccount(row)
	page.deleteAccount(row)
	if len(host.pending) != 2 {
		t.Fatalf("scheduled %d jobs, want one refresh and one delete", len(host.pending))
	}
	// Finish deletion before the refresh that started before it.
	host.pending[0], host.pending[1] = host.pending[1], host.pending[0]
	host.next()
	checkRows := func() {
		t.Helper()
		if len(page.data.Accounts) != 1 || page.data.Accounts[0].ID != "u_other" {
			t.Fatalf("accounts: %+v", page.data.Accounts)
		}
	}
	checkRows()
	host.next()
	checkRows()
	host.readErr = nil // the next refresh returns a stale list
	host.next()
	checkRows()
	if host.requests != 1 || host.fresh != 2 {
		t.Fatalf("requests = %d, refreshes = %d", host.requests, host.fresh)
	}
}

func TestCloudUsersDeletePermissionsFollowSignedInAccount(t *testing.T) {
	host := &deleteTestHost{signedIn: "u_admin"}
	page := New(host)
	page.Refresh(true)
	host.signedIn = "u_other_admin"
	host.next()
	tt := ui.NewTester(page.View, 800, 500)
	if err := tt.Click(locales.CloudUsersDelete()); err == nil {
		t.Fatal("delete button visible for a different login")
	}
	host.signedIn = "u_admin"
	host.readErr = errors.New("offline")
	page.Refresh(true)
	host.next()
	if page.data.Accounts[0].CanDelete {
		t.Fatal("failed refresh kept cached delete permission")
	}
}

func TestCloudUsersDeleteErrors(t *testing.T) {
	for _, tc := range []struct {
		outcome DeleteOutcome
		label   func() string
		refresh bool
		removed bool
	}{
		{DeleteForbidden, locales.CloudUsersDeleteForbidden, false, false},
		{DeleteInvalid, locales.CloudUsersDeleteInvalid, false, false},
		{DeleteFailed, locales.CloudUsersDeleteFailed, false, false},
		{DeleteNotFound, nil, true, true},
		{DeleteUnknown, locales.CloudUsersDeleteUnknown, true, false},
	} {
		host := &deleteTestHost{confirm: true, deleteErr: tc.outcome}
		page := New(host)
		page.data = &heyaapi.CloudUsers{Accounts: []heyaapi.CloudUser{{ID: "u_target"}}}
		page.deleteAccount(cloudUserRows(page.data.Accounts, "", nil)[0])
		host.next()
		if tc.label == nil {
			if page.deleteErr != DeleteSucceeded {
				t.Fatalf("delete error = %v", page.deleteErr)
			}
		} else if page.deleteErr == DeleteSucceeded || deleteErrorText(page.deleteErr) != tc.label() {
			t.Fatalf("unexpected delete error for %v: %v", tc.outcome, page.deleteErr)
		}
		if got := page.AccountName("u_target") == ""; got != tc.removed {
			t.Fatalf("%v: row removed = %v", tc.outcome, got)
		}
		if got := len(host.pending) != 0; got != tc.refresh {
			t.Fatalf("%v: queued refresh = %v", tc.outcome, got)
		}
		if !tc.refresh {
			page.Refresh(true)
		}
		host.next()
		if host.fresh != 1 || page.deleteErr != DeleteSucceeded || page.deleteRefreshed != (tc.outcome == DeleteUnknown) {
			t.Fatalf("%v: unexpected state after refresh", tc.outcome)
		}
		page.Left()
		if page.deleteErr != DeleteSucceeded || page.deleteRefreshed {
			t.Fatalf("%v: error still present after leaving", tc.outcome)
		}
	}
}
