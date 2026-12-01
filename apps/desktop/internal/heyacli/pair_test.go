//go:build !windows

package heyacli

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func script(t *testing.T, body string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fake-node")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HEYA_MAC_NODE", path)
	t.Setenv("HEYA_MAC_REPO", t.TempDir())
}
func TestReadPairingAndDrain(t *testing.T) {
	script(t, `echo '正在连接'
echo 'heyaapp:1:fake-secret'
i=0
while [ "$i" -lt 2000 ]; do echo '丢弃'; i=$((i+1)); done
`)
	p, err := RunPairCLI(context.Background(), "finger")
	if err != nil {
		t.Fatal("failed to read pairing")
	}
	if p.PairingString() != "heyaapp:1:fake-secret" {
		t.Fatal("wrong pairing string")
	}
	if err := p.Wait(); err != nil {
		t.Fatal(err)
	}
}
func TestTimeout(t *testing.T) {
	script(t, "while :; do :; done\n")
	_, err := run(context.Background(), "finger", 30*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "超时") {
		t.Fatal("missing timeout")
	}
}
func TestCancellationSendsTERM(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "terminated")
	t.Setenv("TERM_MARKER", marker)
	script(t, `trap 'echo yes > "$TERM_MARKER"; exit 1' TERM
echo 'heyaapp:1:fake-secret'
while :; do :; done
`)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p, err := RunPairCLI(ctx, "finger")
	if err != nil {
		t.Fatal("failed to start")
	}
	cancel()
	if err := p.Wait(); err == nil {
		t.Fatal("cancelled process succeeded")
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("SIGTERM was not delivered")
	}
}
func TestStderrSecretDiscarded(t *testing.T) {
	script(t, "echo 'heyaapp:1:fake-secret' >&2\nexit 1\n")
	_, err := RunPairCLI(context.Background(), "finger")
	if err == nil || strings.Contains(err.Error(), "heyaapp:") {
		t.Fatal("stderr leaked pairing string")
	}
}
func TestStderrChineseKept(t *testing.T) {
	script(t, "echo 'app: 先在配置里加 app 段' >&2\nexit 1\n")
	_, err := RunPairCLI(context.Background(), "finger")
	if err == nil || !strings.Contains(err.Error(), "app: 先在配置里加 app 段") {
		t.Fatalf("stderr line not kept intact: %v", err)
	}
}
