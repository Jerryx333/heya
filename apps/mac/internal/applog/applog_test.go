package applog

import (
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
	"time"
)

func TestOpenKeepsCrashesAndLogs(t *testing.T) {
	defer debug.SetCrashOutput(nil, debug.CrashOptions{})
	dir, diag := t.TempDir(), t.TempDir()
	clock := time.Date(2026, 10, 29, 13, 0, 0, 0, time.UTC)
	now := func() time.Time { return clock }
	os.WriteFile(filepath.Join(diag, "Heya-2026-10-29-120000.ips"), []byte("report"), 0o600)
	os.WriteFile(filepath.Join(diag, "Ikaga-2026-10-29-120000.ips"), []byte("other"), 0o600)

	// A run that ended well leaves only the header: nothing to keep.
	initial, err := Open(dir, "Heya test", diag, now)
	if err != nil {
		t.Fatal(err)
	}
	defer initial.file.file.Close()
	header, _ := os.ReadFile(filepath.Join(dir, "crash.log"))
	if !strings.HasPrefix(string(header), "Heya test, started 2026-10-29T13:00:00Z\n") {
		t.Errorf("crash.log 第一行不对：%q", header)
	}
	if _, err := os.Stat(filepath.Join(dir, "crashes", "Heya-2026-10-29-120000.ips")); err != nil {
		t.Errorf("系统的崩溃报告没收进来：%v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "crashes", "Ikaga-2026-10-29-120000.ips")); err == nil {
		t.Error("别的 App 的报告也收了")
	}

	// A crash wrote under the header: the next start keeps it.
	f, _ := os.OpenFile(filepath.Join(dir, "crash.log"), os.O_APPEND|os.O_WRONLY, 0)
	f.WriteString("fatal error: all goroutines are asleep\n")
	f.Close()
	os.Remove(filepath.Join(dir, "crashes", "Heya-2026-10-29-120000.ips"))
	clock = clock.Add(time.Hour)
	// Windows cannot rename a file while the previous crash handle is open.
	_ = debug.SetCrashOutput(nil, debug.CrashOptions{})
	logs, err := Open(dir, "Heya test", diag, now)
	if err != nil {
		t.Fatal(err)
	}
	defer logs.file.file.Close()
	kept, err := os.ReadFile(filepath.Join(dir, "crashes", clock.Format(stamp)+"-crash.log"))
	if err != nil || !strings.Contains(string(kept), "all goroutines are asleep") {
		t.Errorf("上次的崩溃没存档：%q %v", kept, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "crashes", "Heya-2026-10-29-120000.ips")); err == nil {
		t.Error("清掉的系统报告又收了一遍（.ips-seen 没起作用）")
	}

	logs.Log.Warn("frames held", "for", "15s")
	text, _ := os.ReadFile(filepath.Join(dir, "heya.log"))
	if !strings.Contains(string(text), "msg=start") || !strings.Contains(string(text), `msg="frames held"`) {
		t.Errorf("heya.log 没写：%q", text)
	}
	path, err := logs.Hang("no frame for 15s")
	if err != nil {
		t.Fatal(err)
	}
	stacks, _ := os.ReadFile(path)
	if !strings.Contains(string(stacks), "no frame for 15s") || !strings.Contains(string(stacks), "goroutine ") {
		t.Errorf("协程栈没写全：%.200q", stacks)
	}
	if info, _ := os.Stat(path); runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("协程栈文件权限 %v", info.Mode().Perm())
	}
}

func TestRotatingAndPrune(t *testing.T) {
	dir := t.TempDir()
	r := &rotating{path: filepath.Join(dir, "heya.log")}
	line := []byte(strings.Repeat("x", 1023) + "\n")
	for i := 0; i < 2*1024+10; i++ {
		if _, err := r.Write(line); err != nil {
			t.Fatal(err)
		}
	}
	defer r.file.Close()
	info, _ := os.Stat(filepath.Join(dir, "heya.log"))
	old, err := os.Stat(filepath.Join(dir, "heya.log.1"))
	if err != nil || info.Size() > maxLog || old.Size() > maxLog {
		t.Errorf("日志没轮转：%v %v", info.Size(), err)
	}
	for _, name := range []string{"20261001-000000.txt", "20261002-000000.txt", "20261003-000000.txt", ".keep"} {
		os.WriteFile(filepath.Join(dir, name), nil, 0o600)
	}
	prune(dir, 3)
	if _, err := os.Stat(filepath.Join(dir, "20261001-000000.txt")); err == nil {
		t.Error("最旧的没删")
	}
	if _, err := os.Stat(filepath.Join(dir, ".keep")); err != nil {
		t.Error("点开头的文件被删了")
	}
}
