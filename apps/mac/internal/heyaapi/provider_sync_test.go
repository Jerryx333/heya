package heyaapi

import (
	"context"
	"io"
	"net/http"
	"testing"
)

func TestProviderSyncContract(t *testing.T) {
	answer := `{"providers":[{"id":"local","uid":"remote","name":"Example"}],"sync":{"pending":[{"uid":"remote","id":"local","name":"Example","source":"Studio Mac","state":"config","reason":"reason","at":1795410000000},{"uid":"new","state":"key-pending","reason":"offline","at":1795410000001}],"warnings":[{"uid":"remote","reason":"changed","at":1795410000000}],"legacy":[{"account":"old","reason":"local only"}],"blocked":[{"computer":"Studio Mac","reason":"identity changed"}]},"elsewhere":[{"computer":"Studio Mac","kind":"chatgpt","label":"Work","here":"signed-out"}]}`
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		if r.Method != "GET" || r.URL.Path != "/api/ai/providers" {
			t.Fatal(r.Method, r.URL.Path)
		}
		io.WriteString(w, answer)
	})
	list, err := c.AIProviders(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if list.Providers[0].UID != "remote" || len(list.Sync.Pending) != 2 || list.Sync.Pending[0].At != 1795410000000 || list.Sync.Pending[1].ID != "" || list.Sync.Pending[1].State != "key-pending" || list.Sync.Pending[0].Reason != "reason" || list.Sync.Pending[0].Source != "Studio Mac" || list.Sync.Pending[1].Source != "" {
		t.Fatal("pending contract", list)
	}
	if len(list.Sync.Blocked) != 1 || list.Sync.Blocked[0].Computer != "Studio Mac" || list.Sync.Blocked[0].Reason != "identity changed" || len(list.Sync.Warnings) != 1 || len(list.Sync.Legacy) != 1 {
		t.Fatal("sync metadata lost", list)
	}
	if len(list.Elsewhere) != 1 || list.Elsewhere[0].Here != "signed-out" || list.Elsewhere[0].Label != "Work" || list.Elsewhere[0].Kind != "chatgpt" {
		t.Fatal("elsewhere contract", list)
	}
	answer = `{"providers":[],"legacy":[]}`
	list, err = c.AIProviders(context.Background())
	if err != nil || len(list.Sync.Pending) != 0 || len(list.Sync.Blocked) != 0 || len(list.Elsewhere) != 0 {
		t.Fatal("old backend compatibility", list, err)
	}
}

func TestProviderSyncRetryContract(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		if r.Method != "POST" || r.URL.Path != "/api/ai/providers/local/sync-retry" || len(body) != 0 {
			t.Fatal(r.Method, r.URL.Path, string(body))
		}
		io.WriteString(w, `{"id":"local","sync":{"pending":[{"uid":"u","id":"local","state":"keychain","source":"Studio Mac"}]}}`)
	})
	sync, err := c.RetryAIProviderSync(context.Background(), "local")
	if err != nil || len(sync.Pending) != 1 || sync.Pending[0].Source != "Studio Mac" {
		t.Fatal(sync, err)
	}
}

func TestProviderSyncConfirmationContract(t *testing.T) {
	for _, tc := range []struct {
		action string
		keep   bool
	}{
		{"sync-keep", true},
		{"sync-delete", false},
	} {
		t.Run(tc.action, func(t *testing.T) {
			c := providersClient(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
				if r.Method != "POST" || r.URL.Path != "/api/ai/providers/local/"+tc.action || len(body) != 0 {
					t.Error(r.Method, r.URL.Path, string(body))
				}
				io.WriteString(w, `{"id":"local","sync":{"pending":[{"uid":"u","id":"other","state":"confirmation-pending","remoteOnly":true}]}}`)
			})
			sync, err := c.ResolveAIProviderSync(context.Background(), "local", tc.keep)
			if err != nil || len(sync.Pending) != 1 || !sync.Pending[0].RemoteOnly {
				t.Fatal(sync, err)
			}
		})
	}
}
