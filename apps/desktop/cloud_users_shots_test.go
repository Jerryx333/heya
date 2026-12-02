package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/pages/cloudusers"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// Use the settings modal with the page's actual question, without opening a native window.
type cloudUsersShotHost struct {
	cloudUsersHost
	confirm func(func() kit.Question) bool
}

func (h cloudUsersShotHost) ConfirmDelete(question func() kit.Question) bool {
	return h.confirm(question)
}

func TestCloudUsersDeleteShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT is not set")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, lang, confirmShot, resultShot string
		status                              int
	}{
		{"success", "zh-Hans", "cloudusers-confirm.png", "cloudusers-after.png", http.StatusOK},
		{"forbidden", "zh-Hans", "", "cloudusers-error-403.png", http.StatusForbidden},
		{"english", "en", "cloudusers-confirm-en.png", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const target = "a***@example.com"
			api := &testAPI{cloudUsers: &heyaapi.CloudUsers{At: testNow.UnixMilli(), Accounts: []heyaapi.CloudUser{
				{ID: "u_sample_member", Identities: []string{target}},
				{ID: "u_sample_self", Identities: []string{"b***@example.com"}},
				{ID: "u_sample_admin", Identities: []string{"c***@example.com"}},
			}}}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.Path {
				case "GET /v1/admin/accounts":
					fmt.Fprint(w, `{"accounts":[{"account":"u_sample_member","can_delete":true},{"account":"u_sample_self","can_delete":false},{"account":"u_sample_admin","can_delete":false}]}`)
				case "GET /v1/admin/invites":
					fmt.Fprint(w, `{"invites":[]}`)
				case "POST /v1/admin/accounts/u_sample_member/delete":
					if tc.status == http.StatusOK {
						fmt.Fprint(w, `{"deleted":["u_sample_member"]}`)
					} else {
						w.WriteHeader(http.StatusForbidden)
						fmt.Fprint(w, `{"error":"forbidden"}`)
					}
				default:
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(srv.Close)

			h := newTestApp(t, api, true)
			h.waitReady(t)
			creds, err := h.store.Load()
			if err != nil {
				t.Fatal(err)
			}
			h.a.cloud = newCloudStateFor([]cloud.Node{{ID: "cn", API: srv.URL}}, &cloud.MemoryBlob{}, "cn")
			h.a.cloud.session = &cloud.Session{Account: "u_sample_self", Device: "d_sample_mac", Key: creds.PrivateKey}
			h.a.cloudUsers = cloudusers.New(cloudUsersShotHost{cloudUsersHost{h.a}, func(question func() kit.Question) bool {
				accepted := false
				h.a.showQuestion(kit.Question{Text: question, Answer: func(yes bool) { accepted = yes }})
				// The list tester is processing the Delete click while the modal is open.
				dialog := ui.NewTester(h.a.settingsView, 1040, 900)
				dialog.SetDark(true)
				dialog.SetLocale(tc.lang)
				dialog.Frame()
				dialog.Frame()
				mustLabel(t, dialog, locales.CloudUsersDeleteTitle())
				mustLabel(t, dialog, locales.CloudUsersDeleteMessage(target))
				cancel, ok := dialog.AccessByRole(ui.RoleButton, locales.CommonCancel())
				if !ok || !cancel.Focused {
					t.Fatalf("Cancel must have focus: %+v", cancel)
				}
				mustLabel(t, dialog, locales.CloudUsersDeleteConfirm())
				if tc.confirmShot != "" {
					saveShot(t, dialog, filepath.Join(dir, tc.confirmShot))
				}
				if tc.status == 0 {
					mustClick(t, dialog, locales.CommonCancel())
				} else {
					mustClick(t, dialog, locales.CloudUsersDeleteConfirm())
				}
				dialog.Frame()
				return accepted
			}})
			h.a.settingsTab = tabCloudUsers
			h.a.selectSettings()
			list := ui.NewTester(h.a.settingsView, 1040, 900)
			list.SetDark(true)
			showLanguage(t, list, tc.lang)
			list.Frame()
			for _, identity := range []string{target, "b***@example.com", "c***@example.com"} {
				mustLabel(t, list, identity)
			}
			deleteButtons := 0
			for _, label := range list.Texts() {
				if label == locales.CloudUsersDelete() {
					deleteButtons++
				}
			}
			if deleteButtons != 1 {
				t.Fatalf("got %d Delete buttons, want 1", deleteButtons)
			}
			if tc.status == http.StatusOK {
				saveShot(t, list, filepath.Join(dir, "cloudusers-list.png"))
			}
			mustClick(t, list, locales.CloudUsersDelete())
			list.Frame()
			if tc.status == http.StatusOK {
				if hasLabel(list, target) || hasLabel(list, locales.CloudUsersDelete()) {
					t.Fatalf("deleted account still visible: %q", list.Texts())
				}
				mustLabel(t, list, "b***@example.com")
				mustLabel(t, list, "c***@example.com")
			} else {
				mustLabel(t, list, target)
				if tc.status == http.StatusForbidden {
					mustLabel(t, list, locales.CloudUsersDeleteForbidden())
				}
			}
			if tc.resultShot != "" {
				saveShot(t, list, filepath.Join(dir, tc.resultShot))
			}
		})
	}
}
