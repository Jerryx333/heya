package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/cloud"
)

// codex-sol: after key-revoked the cloud key is new, so the
// pairing with heya changes to it as well (one key, design §2.1).
func TestCloudKeyRevokedPairsAgain(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.cloud = newCloudStateFor([]cloud.Node{{ID: "cn", API: "http://127.0.0.1:1"}}, &cloud.MemoryBlob{}, "cn")
	calls := 0
	h.a.signIn(func(_ context.Context, d cloud.NewDevice) (cloud.Login, error) {
		calls++
		if calls == 1 {
			return cloud.Login{}, &cloud.Error{Status: 409, Code: "key-revoked"}
		}
		return cloud.Login{Account: "u_test", Device: "d_new"}, nil
	}, "GitHub")
	// The old pairing goes, and Heya pairs again (with the new key, cloudKey).
	waitFor(t, func() bool { _, err := h.store.Load(); return err != nil })
	if h.a.cloud.session == nil || h.a.cloud.session.Device != "d_new" {
		t.Fatal("没登录上")
	}
}

// codex-sol: cancelling while the OAuth finish runs does not sign in.
func TestCloudOAuthCancelDuringFinish(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	release := make(chan struct{})
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/auth/oauth/github/start":
			w.Write([]byte(`{"flow":"f","url":"https://github.example/x"}`))
		case "/v1/auth/oauth/finish":
			<-release
			w.Write([]byte(`{"account":"u_a","device":"d_a"}`))
		}
	}))
	defer node.Close()
	blob := &cloud.MemoryBlob{}
	h.a.cloud = newCloudStateFor([]cloud.Node{{ID: "intl", API: node.URL}}, blob, "intl")
	h.a.startOAuth("github", func(string) {})
	h.a.dispatch = func(fn func()) { go fn() }
	h.a.oauthURL("heya://login?r=ok")
	// The page's 取消.
	h.a.cancelSignIn()
	close(release)
	time.Sleep(300 * time.Millisecond)
	if h.a.cloud.session != nil || blob.Data != nil {
		t.Fatal("取消后仍然登录了")
	}
}

// codex-sol: a heya://login?error=<anything> from elsewhere neither
// ends the sign-in nor puts its words on the page.
func TestCloudForeignErrorLink(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.cloud = newCloudStateFor([]cloud.Node{{ID: "intl", API: "http://127.0.0.1:1"}}, &cloud.MemoryBlob{}, "intl")
	h.a.cloud.flow = &cloud.Flow{ID: "f", Kind: "github"}
	h.a.oauthURL("heya://login?error=REVIEW_INJECTED_TEXT")
	if strings.Contains(sayM1Text(h.a.cloud.err), "REVIEW_INJECTED_TEXT") || h.a.cloud.flow == nil {
		t.Fatalf("err %q flow %v", h.a.cloud.err, h.a.cloud.flow)
	}
}
