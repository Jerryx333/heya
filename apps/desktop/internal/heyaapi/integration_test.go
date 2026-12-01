package heyaapi

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestIntegrationDevServer pairs with scripts/app-dev-server.ts, opens the
// event stream, sends a message and waits for the fake agent's reply. It is
// the only test that uses the network and a real daemon; HEYA_MAC_IT=1 turns it
// on, and everything else skips it.
func TestIntegrationDevServer(t *testing.T) {
	if os.Getenv("HEYA_MAC_IT") != "1" {
		t.Skip("set HEYA_MAC_IT=1 to run against scripts/app-dev-server.ts")
	}
	const node = "/opt/homebrew/bin/node"
	if _, err := os.Stat(node); err != nil {
		t.Skipf("%s is not installed", node)
	}
	root := repoRoot(t)
	port := freePort(t)
	home := t.TempDir()
	url := fmt.Sprintf("http://127.0.0.1:%d", port)

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	serverOutput := newOutputCollector()
	server := startChild(t, ctx, root, node, serverOutput, false,
		"scripts/app-dev-server.ts", "--port", strconv.Itoa(port), "--home", home, "--no-pair", "--no-startup-wait")
	defer server.stop()
	if err := serverOutput.waitFor(ctx, "listening on "+url); err != nil {
		t.Fatal(err)
	}

	// The dev server prints only the QR code, so a helper drives the same
	// pairing flow (and the owner's y) against the same heya home.
	helperOutput := newOutputCollector()
	helper := startChild(t, ctx, root, node, helperOutput, true, testdataPath(t, "pair-helper.ts"), home, url)
	defer helper.stop()
	if err := helperOutput.waitFor(ctx, PairingPrefix+PairingVersion+":"); err != nil {
		t.Fatal(err)
	}
	pairingText, ok := findPairingString(helperOutput.String())
	if !ok {
		t.Fatal("the helper printed no pairing string")
	}
	pairing, err := ParsePairing(pairingText, time.Now())
	if err != nil {
		t.Fatalf("parse the helper's pairing string: %v", err)
	}
	if pairing.URL != url {
		t.Fatalf("pairing URL %q, want %q", pairing.URL, url)
	}

	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient(pairing.URL, NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	pairCtx, pairCancel := context.WithTimeout(ctx, 10*time.Second)
	defer pairCancel()
	response, err := client.Pair(pairCtx, pairing.Code, "heya-mac-it")
	if err != nil {
		t.Fatalf("pair: %v", err)
	}
	if response.Status != "pending" || response.DeviceID == "" {
		t.Fatalf("pair response %+v", response)
	}
	expectedFingerprint, err := Fingerprint(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if response.Fingerprint != expectedFingerprint {
		t.Errorf("fingerprint %q, want %q", response.Fingerprint, expectedFingerprint)
	}
	client.SetDeviceID(response.DeviceID)

	if err := helperOutput.waitFor(ctx, "输入 y 确认"); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(helper.stdin, "y\n"); err != nil {
		t.Fatalf("confirm the device: %v", err)
	}
	_ = helper.stdin.Close()

	deadline := time.Now().Add(20 * time.Second)
	for {
		me, err := client.Me(ctx)
		if err == nil && me.Status == "active" {
			if me.Fingerprint != expectedFingerprint {
				t.Errorf("GET /api/me fingerprint %q, want %q", me.Fingerprint, expectedFingerprint)
			}
			break
		}
		var failure *Error
		if errors.As(err, &failure) && failure.Code == "revoked" {
			t.Fatalf("the device was revoked: %v", err)
		}
		if time.Now().After(deadline) {
			t.Fatalf("device did not become active: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}

	streamCtx, streamCancel := context.WithCancel(ctx)
	events := make(chan StreamEvent, 64)
	frames := make(chan StreamFrame, 64)
	streamDone := make(chan error, 1)
	go func() {
		streamDone <- client.Events(streamCtx, EventHandlers{
			Event: func(event StreamEvent) { events <- event },
			Frame: func(frame StreamFrame) { frames <- frame },
		})
	}()
	waitForHello(t, frames, ctx)

	clientID, err := NewClientID()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.SendMessage(ctx, clientID, "集成测试：你好"); err != nil {
		t.Fatalf("send message: %v", err)
	}
	waitForReply(t, events, ctx)

	if _, err := client.Pending(ctx); err != nil {
		t.Fatalf("pending: %v", err)
	}

	streamCancel()
	select {
	case err := <-streamDone:
		if err != nil && !errors.Is(err, context.Canceled) {
			t.Errorf("Events returned %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("Events did not return after cancel")
	}
}

func waitForHello(t *testing.T, frames <-chan StreamFrame, ctx context.Context) {
	t.Helper()
	timeout := time.After(15 * time.Second)
	for {
		select {
		case frame := <-frames:
			if frame.Name == "hello" {
				return
			}
		case <-ctx.Done():
			t.Fatal("context ended before hello")
		case <-timeout:
			t.Fatal("no hello frame")
		}
	}
}

func waitForReply(t *testing.T, events <-chan StreamEvent, ctx context.Context) {
	t.Helper()
	timeout := time.After(30 * time.Second)
	for {
		select {
		case event := <-events:
			if event.Event.Kind == "out" && strings.Contains(event.Event.Text, "收到：") {
				return
			}
		case <-ctx.Done():
			t.Fatal("context ended before the reply")
		case <-timeout:
			t.Fatal("no out event with the fake agent's reply")
		}
	}
}

func repoRoot(t *testing.T) string {
	t.Helper()
	for dir := filepath.Dir(testFile(t)); ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, "scripts", "app-dev-server.ts")); err == nil {
			return dir
		}
		if filepath.Dir(dir) == dir {
			t.Fatal("cannot find the repository root above the test")
		}
	}
}

func testdataPath(t *testing.T, name string) string {
	t.Helper()
	return filepath.Join(filepath.Dir(testFile(t)), "testdata", name)
}

func testFile(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate the test file")
	}
	return file
}

func freePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	return port
}

type child struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
}

func startChild(t *testing.T, ctx context.Context, dir, name string, stdout io.Writer, withStdin bool, args ...string) *child {
	t.Helper()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Stdout = stdout
	// The server's log lines are noise here, and never carry a key, a pairing
	// code or an Access secret.
	cmd.Stderr = io.Discard
	var stdin io.WriteCloser
	if withStdin {
		var err error
		stdin, err = cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	return &child{cmd: cmd, stdin: stdin}
}

func (c *child) stop() {
	if c.stdin != nil {
		_ = c.stdin.Close()
	}
	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	_ = c.cmd.Wait()
}

// outputCollector keeps a child's stdout so the test can wait for a line
// without printing it: it holds the pairing string.
type outputCollector struct {
	mu      sync.Mutex
	text    strings.Builder
	changed chan struct{}
}

func newOutputCollector() *outputCollector {
	return &outputCollector{changed: make(chan struct{}, 1)}
}

func (c *outputCollector) Write(p []byte) (int, error) {
	c.mu.Lock()
	c.text.Write(p)
	c.mu.Unlock()
	select {
	case c.changed <- struct{}{}:
	default:
	}
	return len(p), nil
}

func (c *outputCollector) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.text.String()
}

func (c *outputCollector) waitFor(ctx context.Context, needle string) error {
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		if strings.Contains(c.String(), needle) {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("timed out waiting for %q", needle)
		case <-c.changed:
		case <-ticker.C:
		}
	}
}

func findPairingString(text string) (string, bool) {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, PairingPrefix+PairingVersion+":") {
			return line, true
		}
	}
	return "", false
}
