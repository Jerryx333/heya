package cloud

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// verifySigned checks a request the way the node does (cloud/auth.go Verify).
func verifySigned(t *testing.T, r *http.Request, node string, pub *ecdsa.PublicKey) {
	t.Helper()
	body, _ := io.ReadAll(r.Body)
	sig, err := base64.StdEncoding.DecodeString(r.Header.Get("X-Heya-Signature"))
	if err != nil {
		t.Fatalf("signature: %v", err)
	}
	sum := sha256.Sum256(SignedString(node, r.Method, r.URL.Path, r.Header.Get("X-Heya-Timestamp"), r.Header.Get("X-Heya-Nonce"), body))
	if !ecdsa.VerifyASN1(pub, sum[:], sig) {
		t.Fatalf("%s %s not signed for node %s", r.Method, r.URL.Path, node)
	}
}

func TestParseNodesAndOrder(t *testing.T) {
	nodes, err := ParseNodes("intl=https://relay.example.com, cn=https://cn.example.invalid/")
	if err != nil {
		t.Fatal(err)
	}
	if got := Order(nodes, "cn"); got[0].ID != "cn" || got[1].ID != "intl" || got[0].API != "https://cn.example.invalid" {
		t.Fatalf("cn first: %+v", got)
	}
	if got := Order(nodes, "intl"); got[0].ID != "intl" {
		t.Fatalf("intl first: %+v", got)
	}
	for _, bad := range []string{"cn=http://example.com", "cn=https://a/b", "cn=https://a?x=1", "cn=https://a,cn=https://b", "x"} {
		if _, err := ParseNodes(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := ParseNodes("cn=http://127.0.0.1:18801"); err != nil {
		t.Errorf("loopback refused: %v", err)
	}
}

func TestRegion(t *testing.T) {
	for _, c := range []struct{ locale, zone, want string }{
		{"zh_CN", "Asia/Jakarta", "cn"},
		{"en_CN", "", "cn"},
		{"zh-Hans_CN", "", "cn"},
		{"en_US", "Asia/Shanghai", "cn"},
		{"zh_TW", "Asia/Taipei", "intl"},
		{"en_ID", "Asia/Jakarta", "intl"},
	} {
		if got := Region(c.locale, c.zone); got != c.want {
			t.Errorf("Region(%q, %q) = %s, want %s", c.locale, c.zone, got, c.want)
		}
	}
}

// A node that does not answer within the wait, or is down, hands the call
// to the other node, and the one that answered is tried first next time.
func TestFailoverToTheOtherNode(t *testing.T) {
	key := testKey(t)
	var slowHits, fastHits atomic.Int32
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		slowHits.Add(1)
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	defer close(release)
	fast := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fastHits.Add(1)
		verifySigned(t, r, "intl", &key.PublicKey)
		fmt.Fprint(w, `{"devices":[{"id":"d_1","kind":"client","name":"Ann 的 MacBook","added":1,"self":true}]}`)
	}))
	defer fast.Close()
	c := &Client{Nodes: []Node{{ID: "cn", API: slow.URL}, {ID: "intl", API: fast.URL}}, Wait: 200 * time.Millisecond}
	start := time.Now()
	devices, err := c.Devices(context.Background(), Signer{Device: "d_1", Key: key})
	if err != nil {
		t.Fatal(err)
	}
	if len(devices) != 1 || !devices[0].Self || time.Since(start) > 2*time.Second {
		t.Fatalf("devices %+v after %v", devices, time.Since(start))
	}
	c.mu.Lock()
	last := c.last
	c.mu.Unlock()
	if last != "intl" {
		t.Fatalf("last = %q", last)
	}
	// Next call goes to intl first: the slow node is not waited on again.
	if _, err := c.Devices(context.Background(), Signer{Device: "d_1", Key: key}); err != nil {
		t.Fatal(err)
	}
	if slowHits.Load() != 1 || fastHits.Load() != 2 {
		t.Fatalf("hits slow %d fast %d", slowHits.Load(), fastHits.Load())
	}
	// A closed node fails over as well.
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	c2 := &Client{Nodes: []Node{{ID: "cn", API: down.URL}, {ID: "intl", API: fast.URL}}}
	if _, err := c2.Devices(context.Background(), Signer{Device: "d_1", Key: key}); err != nil {
		t.Fatal(err)
	}
	// Both down: ErrUnreachable, said in words.
	c3 := &Client{Nodes: []Node{{ID: "cn", API: down.URL}}}
	_, err = c3.Devices(context.Background(), Signer{Device: "d_1", Key: key})
	if !errors.Is(err, ErrUnreachable) || !strings.Contains(Describe(err), "没连上") {
		t.Fatalf("err %v", err)
	}
}

// A refusal is an answer: the other node is not asked.
func TestRefusalDoesNotFailOver(t *testing.T) {
	var other atomic.Int32
	a := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(400)
		fmt.Fprint(w, `{"error":"bad-code"}`)
	}))
	defer a.Close()
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { other.Add(1) }))
	defer b.Close()
	c := &Client{Nodes: []Node{{ID: "cn", API: a.URL}, {ID: "intl", API: b.URL}}}
	_, err := c.FinishCode(context.Background(), Flow{Node: c.Nodes[0], ID: "f"}, "123456", NewDevice{Name: "Mac", Key: testKey(t)})
	if Code(err) != "bad-code" || other.Load() != 0 || !strings.Contains(Describe(err), "验证码不对") {
		t.Fatalf("err %v other %d", err, other.Load())
	}
}

// The sign-in signs the flow and the key the way the node checks
// (JoinMessage), and finishes on the node the flow began on.
func TestEmailSignIn(t *testing.T) {
	key := testKey(t)
	pub, _ := key.PublicKey.Bytes()
	var finishOn atomic.Value
	mux := func(id string) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1/auth/code/start":
				var in struct{ Kind, To string }
				json.NewDecoder(r.Body).Decode(&in)
				if in.Kind != "email" || in.To != "a@qq.com" {
					t.Errorf("start %+v", in)
				}
				fmt.Fprint(w, `{"flow":"f_1","resend":60}`)
			case "/v1/auth/code/finish":
				finishOn.Store(id)
				var in struct {
					Flow, Code string
					Sig        []byte
					Device     struct {
						Kind, Name string
						Key        []byte
					}
				}
				json.NewDecoder(r.Body).Decode(&in)
				sum := sha256.Sum256(JoinMessage(in.Flow, in.Device.Key))
				if in.Code != "123456" || in.Device.Kind != "client" || string(in.Device.Key) != string(pub) || !ecdsa.VerifyASN1(&key.PublicKey, sum[:], in.Sig) {
					t.Errorf("finish %+v", in)
				}
				fmt.Fprint(w, `{"account":"u_A","device":"d_B","new":true}`)
			}
		})
	}
	cn, intl := httptest.NewServer(mux("cn")), httptest.NewServer(mux("intl"))
	defer cn.Close()
	defer intl.Close()
	c := &Client{Nodes: []Node{{ID: "cn", API: cn.URL}, {ID: "intl", API: intl.URL}}}
	f, err := c.StartCode(context.Background(), " a@qq.com ")
	if err != nil || f.Node.ID != "cn" || f.Resend != 60 {
		t.Fatalf("flow %+v %v", f, err)
	}
	login, err := c.FinishCode(context.Background(), f, " 123456", NewDevice{Name: "Ann 的 MacBook", Key: key})
	if err != nil || login.Account != "u_A" || login.Device != "d_B" || !login.New || finishOn.Load() != "cn" {
		t.Fatalf("login %+v %v on %v", login, err, finishOn.Load())
	}
}

func TestOAuthResult(t *testing.T) {
	if r, err := OAuthResult("heya://login?r=abc"); err != nil || r != "abc" {
		t.Fatalf("%q %v", r, err)
	}
	if _, err := OAuthResult("heya://login?error=flow-gone"); Code(err) != "flow-gone" {
		t.Fatalf("%v", err)
	}
	for _, bad := range []string{"heya://other?r=x", "https://login?r=x", "heya://login"} {
		if _, err := OAuthResult(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if Mask("ann@qq.com") != "a***@qq.com" {
		t.Fatal(Mask("ann@qq.com"))
	}
}

func TestSessionNeverPrintsTheKey(t *testing.T) {
	s := Session{Account: "u_A", Device: "d_B", Key: []byte("SECRET-KEY-BYTES")}
	for _, out := range []string{s.String(), fmt.Sprintf("%v %+v %#v", s, s, s)} {
		if strings.Contains(out, "SECRET") || strings.Contains(out, base64.StdEncoding.EncodeToString(s.Key)) {
			t.Fatalf("leaked: %s", out)
		}
	}
	b := &MemoryBlob{}
	if got, err := LoadSession(b); got != nil || err != nil {
		t.Fatal(got, err)
	}
	if err := SaveSession(b, s); err != nil {
		t.Fatal(err)
	}
	if got, err := LoadSession(b); err != nil || got.Device != "d_B" {
		t.Fatal(got, err)
	}
}

// codex-sol 第三轮: a code past its time ends the wait, even while the node
// does not answer.
func TestDeviceCodeLoginEndsWhenExpired(t *testing.T) {
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	c := &Client{Nodes: []Node{{ID: "cn", API: down.URL}}, Wait: 50 * time.Millisecond}
	dc := DeviceCode{Node: c.Nodes[0], Code: "x", UserCode: "WXYZ-2345", Expires: time.Now().Add(200 * time.Millisecond), Interval: 20 * time.Millisecond}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err := c.DeviceCodeLogin(ctx, dc)
	if Code(err) != "flow-gone" {
		t.Fatalf("过期后还在等：%v", err)
	}
}

// codex-sol 第三轮: the node that has the code may be the one that did not
// answer: "unknown" from the other is not "wrong code".
func TestShowDeviceCodeUnreachableIsNotWrongCode(t *testing.T) {
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	gone := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(410)
		w.Write([]byte(`{"error":"flow-gone"}`))
	}))
	defer gone.Close()
	s := Signer{Device: "d_1", Key: testKey(t)}
	for _, nodes := range [][]Node{{{ID: "cn", API: down.URL}, {ID: "intl", API: gone.URL}}, {{ID: "intl", API: gone.URL}, {ID: "cn", API: down.URL}}} {
		c := &Client{Nodes: nodes, Wait: 100 * time.Millisecond}
		_, err := c.ShowDeviceCode(context.Background(), s, "WXYZ-2345")
		if !errors.Is(err, ErrUnreachable) {
			t.Fatalf("%v: %v", nodes[0].ID, err)
		}
	}
}

// A new account's invite code goes with the device; the node's refusals read as words.
func TestInviteSentAndDescribed(t *testing.T) {
	key := testKey(t)
	var got atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Device struct{ Invite string } }
		json.NewDecoder(r.Body).Decode(&in)
		got.Store(in.Device.Invite)
		w.WriteHeader(403)
		fmt.Fprint(w, `{"error":"invite-required"}`)
	}))
	defer srv.Close()
	c := &Client{Nodes: []Node{{ID: "cn", API: srv.URL}}}
	_, err := c.FinishCode(context.Background(), Flow{Node: c.Nodes[0], ID: "f_1"}, "123456", NewDevice{Name: "m", Key: key, Invite: " ABCDE-FGHJK "})
	if Code(err) != "invite-required" || got.Load() != "ABCDE-FGHJK" {
		t.Fatalf("err %v invite %q", err, got.Load())
	}
	if d := Describe(err); !strings.Contains(d, "激活码") {
		t.Fatal(d)
	}
	if d := Describe(&Error{Status: 403, Code: "account-disabled"}); !strings.Contains(d, "停用") {
		t.Fatal(d)
	}
}

func TestWindowsPlatformFallsBackOnlyWhenRelayRejectsIt(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		var got []string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct{ Device map[string]string }
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			platform := body.Device["platform"]
			got = append(got, platform)
			if legacy && platform == "windows" {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprint(w, `{"error":"invalid"}`)
				return
			}
			fmt.Fprint(w, `{"ok":true}`)
		}))
		node := Node{ID: "cn", API: server.URL}
		c := &Client{}
		device := map[string]any{"platform": "windows"}
		var out struct{ OK bool }
		_, err := c.callWithDesktopPlatform(context.Background(), []Node{node},
			request{method: http.MethodPost, path: "/login", body: map[string]any{"device": device}}, device, &out)
		server.Close()
		want := "windows"
		if legacy {
			want = "windows,"
		}
		if err != nil || !out.OK || strings.Join(got, ",") != want {
			t.Fatalf("legacy=%t: requests=%v response=%+v error=%v", legacy, got, out, err)
		}
	}
}

func TestWindowsPlatformDoesNotRetryOtherHTTPStatuses(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusConflict)
		fmt.Fprint(w, `{"error":"invalid"}`)
	}))
	defer server.Close()
	device := map[string]any{"platform": "windows"}
	c := &Client{}
	_, err := c.callWithDesktopPlatform(context.Background(), []Node{{ID: "cn", API: server.URL}},
		request{method: http.MethodPost, path: "/login", body: map[string]any{"device": device}}, device, nil)
	if Code(err) != "invalid" || calls != 1 || device["platform"] != "windows" {
		t.Fatalf("calls=%d platform=%v error=%v", calls, device["platform"], err)
	}
}

func TestDeleteAccount(t *testing.T) {
	for _, tc := range []struct {
		status  int
		body    string
		deleted []string
		code    string
	}{
		{200, `{"deleted":["u_target","u_merged"]}`, []string{"u_target", "u_merged"}, ""},
		{410, `{"error":"account-deleted"}`, []string{"u_target"}, ""},
		{403, `{"error":"forbidden"}`, nil, "forbidden"},
	} {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			key := testKey(t)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, err := io.ReadAll(r.Body)
				if err != nil || string(body) != `{"confirm":true}` || r.Method != http.MethodPost || r.URL.Path != "/v1/admin/accounts/u_target/delete" {
					t.Error("unexpected delete request")
				}
				r.Body = io.NopCloser(strings.NewReader(string(body)))
				verifySigned(t, r, "cn", &key.PublicKey)
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer srv.Close()
			c := &Client{Nodes: []Node{{ID: "cn", API: srv.URL}}}
			got, err := c.DeleteAccount(context.Background(), Signer{Device: "d_admin", Key: key}, "u_target")
			if !slices.Equal(got, tc.deleted) || Code(err) != tc.code || (err != nil) != (tc.code != "") {
				t.Fatalf("DeleteAccount = %v, %v", got, err)
			}
		})
	}
}

func TestDeleteAccountDoesNotFailOver(t *testing.T) {
	for _, outcome := range []string{"timeout", "500", "503", "truncated body", "invalid JSON"} {
		t.Run(outcome, func(t *testing.T) {
			first := make(chan struct{}, 1)
			preferred := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				first <- struct{}{}
				switch outcome {
				case "timeout":
					_, _ = io.Copy(io.Discard, r.Body)
					<-r.Context().Done()
				case "500":
					w.WriteHeader(http.StatusInternalServerError)
				case "503":
					w.WriteHeader(http.StatusServiceUnavailable)
				case "truncated body":
					w.Header().Set("Content-Length", "100")
					fmt.Fprint(w, "{")
				case "invalid JSON":
					fmt.Fprint(w, "{")
				}
			}))
			defer preferred.Close()
			backup := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				t.Error("backup received a delete request")
				w.WriteHeader(http.StatusInternalServerError)
			}))
			defer backup.Close()
			c := &Client{Nodes: []Node{{ID: "cn", API: backup.URL}, {ID: "intl", API: preferred.URL}}, Wait: 100 * time.Millisecond}
			c.answered(c.Nodes[1])
			_, err := c.DeleteAccount(context.Background(), Signer{Device: "d_admin", Key: testKey(t)}, "u_target")
			if !errors.Is(err, ErrDeleteUnknown) {
				t.Fatalf("DeleteAccount error = %v", err)
			}
			select {
			case <-first:
			default:
				t.Fatal("preferred node did not receive a delete request")
			}
		})
	}
}
