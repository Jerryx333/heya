package heyaapi

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

var noncePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

func TestBodySHA256AndNonce(t *testing.T) {
	const emptySHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	if got := BodySHA256(nil); got != emptySHA256 {
		t.Errorf("empty body SHA-256 %s", got)
	}
	nonce, err := NewNonce(nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(nonce) != 32 || !noncePattern.MatchString(nonce) {
		t.Errorf("nonce %q is not 32 base64url characters", nonce)
	}
	if strings.ContainsRune(nonce, '=') {
		t.Errorf("nonce %q has padding", nonce)
	}
}

// verifyRequest rebuilds the signing string from the request as it arrived and
// checks it with the device's public key, independently of the client code.
func verifyRequest(t *testing.T, r *http.Request, publicKey *ecdsa.PublicKey) []byte {
	t.Helper()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Errorf("%s %s: read body: %v", r.Method, r.URL.RequestURI(), err)
		return nil
	}
	timestamp, nonce, signatureText := r.Header.Get(HeaderTimestamp), r.Header.Get(HeaderNonce), r.Header.Get(HeaderSignature)
	if timestamp == "" || nonce == "" || signatureText == "" {
		t.Errorf("%s %s: missing signing headers", r.Method, r.URL.RequestURI())
		return body
	}
	if !noncePattern.MatchString(nonce) {
		t.Errorf("nonce %q is not 16–64 base64url characters", nonce)
	}
	millis, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		t.Errorf("timestamp %q is not an integer", timestamp)
	} else if delta := time.Since(time.UnixMilli(millis)); delta > time.Minute || delta < -time.Minute {
		t.Errorf("timestamp is %v away from now", delta)
	}
	signature, err := base64.StdEncoding.DecodeString(signatureText)
	if err != nil {
		t.Errorf("signature is not standard base64: %v", err)
		return body
	}
	text := SigningString(r.Method, r.URL.RequestURI(), timestamp, nonce, BodySHA256(body))
	digest := sha256.Sum256([]byte(text))
	if !ecdsa.VerifyASN1(publicKey, digest[:], signature) {
		t.Errorf("signature does not verify for %s %s", r.Method, r.URL.RequestURI())
	}
	return body
}

func newSignedClient(t *testing.T, server *httptest.Server, signer *Signer) *Client {
	t.Helper()
	client, err := NewClient(server.URL, signer)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestSignsGETWithQuery(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var gotPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		mu.Lock()
		gotPath = r.URL.RequestURI()
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"events":[],"oldest":0,"watermark":7}`)
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "device-id"
	client := newSignedClient(t, server, signer)
	page, err := client.History(context.Background(), 120, 50)
	if err != nil {
		t.Fatal(err)
	}
	if page.Watermark != 7 {
		t.Errorf("watermark %d", page.Watermark)
	}
	mu.Lock()
	defer mu.Unlock()
	if gotPath != "/api/history?before=120&limit=50" {
		t.Errorf("path %q, want the contract's example", gotPath)
	}
}

func TestSignsPOSTWithBody(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	const clientID = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		if r.Method != http.MethodPost || r.URL.RequestURI() != "/api/messages" {
			t.Errorf("request %s %s", r.Method, r.URL.RequestURI())
		}
		if r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("content type %q", r.Header.Get("Content-Type"))
		}
		if r.Header.Get(HeaderDevice) != "device-id" {
			t.Errorf("device header %q", r.Header.Get(HeaderDevice))
		}
		var sent struct {
			ClientID string `json:"clientId"`
			Text     string `json:"text"`
		}
		if err := json.Unmarshal(body, &sent); err != nil || sent.ClientID != clientID || sent.Text != "你好 heya" {
			t.Errorf("body %s, %v", body, err)
		}
		io.WriteString(w, `{"requestId":"app:`+clientID+`"}`)
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "device-id"
	client := newSignedClient(t, server, signer)
	response, err := client.SendMessage(context.Background(), clientID, "你好 heya")
	if err != nil {
		t.Fatal(err)
	}
	if response.RequestID != "app:"+clientID {
		t.Errorf("request id %q", response.RequestID)
	}
}

func Test807SignsSSEGet(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var accept string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		if r.URL.Path == "/api/status" {
			io.WriteString(w, `{"apiMajor":1}`)
			return
		}
		mu.Lock()
		accept = r.Header.Get("Accept")
		mu.Unlock()
		if r.Header.Get("X-Heya-Circle-Version") != "2" {
			t.Error("807: SSE must advertise playback before GET circle")
		}
		if r.URL.RequestURI() != "/api/events" {
			t.Errorf("path %q", r.URL.RequestURI())
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		io.WriteString(w, "event: hello\ndata: {\"watermark\":1,\"oldest\":0,\"serverTime\":1}\n\n")
		io.WriteString(w, "id: 1\nevent: event\ndata: {\"id\":1,\"kind\":\"in\",\"text\":\"hi\",\"createdAt\":2}\n\n")
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "device-id"
	client := newSignedClient(t, server, signer)
	client.Sleep = func(context.Context, time.Duration) error { return context.Canceled }

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events := make(chan StreamEvent, 1)
	frames := make(chan StreamFrame, 1)
	go func() {
		_ = client.Events(ctx, EventHandlers{
			Event: func(event StreamEvent) { events <- event },
			Frame: func(frame StreamFrame) { frames <- frame },
		})
	}()
	select {
	case frame := <-frames:
		if frame.Name != "hello" || !strings.Contains(string(frame.Data), "watermark") {
			t.Errorf("frame %+v", frame)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no hello frame")
	}
	select {
	case event := <-events:
		if event.ID != 1 || event.Event.Text != "hi" || event.Event.Kind != "in" {
			t.Errorf("event %+v", event)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no event")
	}
	mu.Lock()
	gotAccept := accept
	mu.Unlock()
	if gotAccept != "text/event-stream" {
		t.Errorf("accept %q", gotAccept)
	}
	cancel()
}

func TestPairDoesNotSendDeviceHeader(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	publicKey, err := PublicKeyBase64(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		if device := r.Header.Get(HeaderDevice); device != "" {
			t.Errorf("pair request carries X-Heya-Device %q", device)
		}
		var sent struct {
			Code      string `json:"code"`
			Name      string `json:"name"`
			PublicKey string `json:"publicKey"`
		}
		if err := json.Unmarshal(body, &sent); err != nil || sent.Code != "code" || sent.Name != "test device" || sent.PublicKey != publicKey {
			t.Errorf("pair body %s, %v", body, err)
		}
		io.WriteString(w, `{"deviceId":"`+strings.Repeat("a", 22)+`","fingerprint":"3F2A-9C10-77B4-0E21-A5D3","status":"pending"}`)
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "already-paired"
	client := newSignedClient(t, server, signer)
	response, err := client.Pair(context.Background(), "code", "test device")
	if err != nil {
		t.Fatal(err)
	}
	if response.Status != "pending" || response.DeviceID == "" {
		t.Errorf("pair response %+v", response)
	}
}

func TestAccessHeadersAndNonces(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var nonces []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		if r.Header.Get(HeaderAccessID) != "access-id" || r.Header.Get(HeaderAccessSecret) != "access-secret" {
			t.Errorf("access headers %q / %q", r.Header.Get(HeaderAccessID), r.Header.Get(HeaderAccessSecret))
		}
		mu.Lock()
		nonces = append(nonces, r.Header.Get(HeaderNonce))
		mu.Unlock()
		io.WriteString(w, `{"deviceId":"d","name":"n","fingerprint":"f","status":"active"}`)
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "device-id"
	signer.Access = &AccessToken{ID: "access-id", Secret: "access-secret"}
	client := newSignedClient(t, server, signer)
	for i := 0; i < 2; i++ {
		if _, err := client.Me(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(nonces) != 2 || nonces[0] == nonces[1] {
		t.Errorf("nonces %v, want two different ones", nonces)
	}
}
