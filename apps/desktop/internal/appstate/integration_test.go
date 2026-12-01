package appstate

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

	"heya/apps/desktop/internal/heyaapi"
)

// TestIntegrationDevServer drives the whole state against a real daemon-free
// heya server: it pairs the way the pairing page does, then works through the
// dev server's demos over the live event stream — an approval that arrives by
// itself and clears once answered, and a task that starts. It is the only
// test here that uses a port and a Node process; HEYA_MAC_IT=1 turns it on.
func TestIntegrationDevServer(t *testing.T) {
	if os.Getenv("HEYA_MAC_IT") != "1" {
		t.Skip("set HEYA_MAC_IT=1 to run against scripts/app-dev-server.ts")
	}
	const node = "/opt/homebrew/bin/node"
	if _, err := os.Stat(node); err != nil {
		t.Skipf("%s is not installed", node)
	}
	root := itRepoRoot(t)
	port := itFreePort(t)
	home := t.TempDir()
	url := fmt.Sprintf("http://127.0.0.1:%d", port)

	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()

	serverOutput := newITOutput()
	server := itStart(t, ctx, root, node, serverOutput, false,
		"scripts/app-dev-server.ts", "--port", strconv.Itoa(port), "--home", home, "--no-pair", "--no-startup-wait")
	defer server.stop()
	if err := serverOutput.waitFor(ctx, "listening on "+url); err != nil {
		t.Fatal(err)
	}

	// The dev server prints only a QR code, so this helper runs the same
	// pairing flow against the same heya home and waits for the owner's y.
	helperOutput := newITOutput()
	helper := itStart(t, ctx, root, node, helperOutput, true,
		filepath.Join(root, "apps", "desktop", "internal", "heyaapi", "testdata", "pair-helper.ts"), home, url)
	defer helper.stop()
	if err := helperOutput.waitFor(ctx, heyaapi.PairingPrefix+heyaapi.PairingVersion+":"); err != nil {
		t.Fatal(err)
	}
	pairingText, ok := itFindPairing(helperOutput.String())
	if !ok {
		t.Fatal("the helper printed no pairing string")
	}

	state := New(Deps{Store: heyaapi.NewMemoryStore(), PollInterval: 500 * time.Millisecond, RetryWait: 500 * time.Millisecond})
	if err := state.Pair(ctx, pairingText, "heya-mac-it"); err != nil {
		t.Fatalf("pair: %v", err)
	}
	if got := state.Snapshot(); got.Connection != WaitingForOwner || got.Fingerprint == "" {
		t.Fatalf("配对之后 %+v", got)
	}
	if err := helperOutput.waitFor(ctx, "输入 y 确认"); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(helper.stdin, "y\n"); err != nil {
		t.Fatalf("confirm the device: %v", err)
	}
	_ = helper.stdin.Close()

	waitFor(t, ctx, state, "连上 heya", func(s Snapshot) bool { return s.Connection == Connected })

	t.Run("审批自己出现，答完自己消失", func(t *testing.T) {
		if _, err := state.Send(ctx, "演示审批"); err != nil {
			t.Fatalf("发消息：%v", err)
		}
		// heya echoes the message back with the same clientId, so the queued
		// row is replaced by the event.
		waitFor(t, ctx, state, "自己发的话回显", func(s Snapshot) bool {
			return len(s.Outgoing) == 0 && len(s.Events) > 0 && strings.Contains(itEventText(s.Events), "演示审批")
		})
		card := waitFor(t, ctx, state, "审批卡", func(s Snapshot) bool {
			return len(s.Pending) > 0 && s.Pending[0].Open()
		}).Pending[0]
		if card.Target != "approval" {
			t.Fatalf("待办第一项是 %q，想要审批", card.Target)
		}
		if card.Approval == nil || card.Approval.Tool != "Bash" {
			t.Fatalf("审批卡没有工具：%+v", card.PendingItem)
		}
		if err := state.Approve(ctx, card.ID); err != nil {
			t.Fatalf("批准：%v", err)
		}
		waitFor(t, ctx, state, "待办清空", func(s Snapshot) bool {
			for _, open := range s.Pending {
				if open.Open() {
					return false
				}
			}
			return s.PendingReady
		})
	})

	t.Run("任务跑起来", func(t *testing.T) {
		if _, err := state.Send(ctx, "演示任务"); err != nil {
			t.Fatalf("发消息：%v", err)
		}
		snapshot := waitFor(t, ctx, state, "在跑的任务", func(s Snapshot) bool {
			for _, task := range s.Tasks {
				if task.Status == "running" {
					return true
				}
			}
			return false
		})
		var running heyaapi.Task
		for _, task := range snapshot.Tasks {
			if task.Status == "running" {
				running = task
			}
		}
		if running.Title != "演示任务" {
			t.Errorf("在跑的任务叫「%s」，想要「演示任务」", running.Title)
		}
		state.OpenTask(ctx, running.ID)
		detail := waitFor(t, ctx, state, "任务详情", func(s Snapshot) bool { return s.Task != nil })
		if detail.Task.Task.Status != "running" {
			t.Errorf("任务详情是 %q", detail.Task.Task.Status)
		}
	})
}

// waitFor keeps the state until it says what the test waits for, and returns
// the snapshot that ended the wait.
func waitFor(t *testing.T, ctx context.Context, state *State, what string, ok func(Snapshot) bool) Snapshot {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for {
		snapshot := state.Snapshot()
		if ok(snapshot) {
			return snapshot
		}
		if ctx.Err() != nil || time.Now().After(deadline) {
			t.Fatalf("等不到%s：连接%v、待办%d、任务%d、事件%d", what, snapshot.Connection,
				len(snapshot.Pending), len(snapshot.Tasks), len(snapshot.Events))
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func itEventText(events []heyaapi.Event) string {
	var text strings.Builder
	for _, event := range events {
		text.WriteString(event.Kind)
		text.WriteString(" ")
		text.WriteString(event.Text)
		text.WriteString("\n")
	}
	return text.String()
}

func itRepoRoot(t *testing.T) string {
	t.Helper()
	for dir := filepath.Dir(itFile(t)); ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, "scripts", "app-dev-server.ts")); err == nil {
			return dir
		}
		if filepath.Dir(dir) == dir {
			t.Fatal("找不到仓库根")
		}
	}
}

func itFile(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("找不到测试文件的位置")
	}
	return file
}

func itFreePort(t *testing.T) int {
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

type itChild struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
}

func itStart(t *testing.T, ctx context.Context, dir, name string, stdout io.Writer, withStdin bool, args ...string) *itChild {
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
	return &itChild{cmd: cmd, stdin: stdin}
}

func (c *itChild) stop() {
	if c.stdin != nil {
		_ = c.stdin.Close()
	}
	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	_ = c.cmd.Wait()
}

// itOutput keeps a child's stdout so the test can wait for a line without
// printing it: the pairing string is in there.
type itOutput struct {
	mu      sync.Mutex
	text    strings.Builder
	changed chan struct{}
}

func newITOutput() *itOutput {
	return &itOutput{changed: make(chan struct{}, 1)}
}

func (o *itOutput) Write(p []byte) (int, error) {
	o.mu.Lock()
	o.text.Write(p)
	o.mu.Unlock()
	select {
	case o.changed <- struct{}{}:
	default:
	}
	return len(p), nil
}

func (o *itOutput) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.text.String()
}

func (o *itOutput) waitFor(ctx context.Context, needle string) error {
	deadline := time.NewTimer(60 * time.Second)
	defer deadline.Stop()
	for {
		if strings.Contains(o.String(), needle) {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("等不到 %q：%w", needle, errors.New("时间到了"))
		case <-deadline.C:
			return fmt.Errorf("等不到 %q", needle)
		case <-o.changed:
		}
	}
}

func itFindPairing(text string) (string, bool) {
	prefix := heyaapi.PairingPrefix + heyaapi.PairingVersion + ":"
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, prefix) {
			return line, true
		}
	}
	return "", false
}
