// Package applog keeps Heya's logs where Ikaga keeps its own, in
// ~/Library/Application Support/Heya (老板 2026-10-29「要给 heya app 做一下
// 日志，方便排查，实现方式参考 ikaga app」):
//
//   - crash.log: what the Go runtime writes as the app dies
//     (debug.SetCrashOutput), under a line naming the build. A crash.log
//     holding more than that line moves to crashes/ at the next start.
//   - crashes/: those, and copies of the reports macOS keeps for Heya in
//     ~/Library/Logs/DiagnosticReports (.ips-seen lists the ones copied).
//   - heya.log: what the app did, one line each; heya.log.1 is the one
//     before, swapped at 2 MB.
//   - hangs/: every goroutine's stack, written when the window stopped
//     drawing (Logs.Hang).
//
// Nothing leaves the Mac. No line holds a key, a signature or a message's
// words.
package applog

import (
	"bufio"
	"fmt"
	"io"
	"log/slog"
	"os"
	"pal/apps/mac/internal/flavor"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"runtime/pprof"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxLog      = 2 << 20
	keepCrashes = 20
	keepHangs   = 10
	stamp       = "20060102-150405"
)

// Logs is one run's logs.
type Logs struct {
	Dir  string
	Log  *slog.Logger
	now  func() time.Time
	file *rotating
}

// Dir is where Heya keeps its logs.
func Dir() string {
	if runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			return filepath.Join(local, "Heya", "desktop", "logs")
		}
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join(os.TempDir(), "Heya")
	}
	return filepath.Join(home, "Library", "Application Support", flavor.SupportDir())
}

// Build names this build: Heya's version, the commit it came from and Go.
func Build(version string) string {
	revision := "dev"
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, setting := range info.Settings {
			if setting.Key == "vcs.revision" && len(setting.Value) >= 7 {
				revision = setting.Value[:7]
			}
		}
	}
	return fmt.Sprintf("Heya %s (%s) %s/%s %s", version, revision, runtime.GOOS, runtime.GOARCH, runtime.Version())
}

// Open starts this run's logs in dir: the last run's crash, if any, goes to
// crashes/, crash.log starts again, and macOS's new reports are copied.
// diagnostics is where macOS keeps them; "" skips them.
func Open(dir, build, diagnostics string, now func() time.Time) (*Logs, error) {
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(filepath.Join(dir, "crashes"), 0o700); err != nil {
		return nil, err
	}
	at := now()
	keepLastCrash(dir, at)
	crashErr := startCrashLog(dir, build, at)
	if crashErr != nil && runtime.GOOS != "windows" {
		return nil, crashErr
	}
	if diagnostics != "" {
		keepSystemCrashes(dir, diagnostics)
	}
	prune(filepath.Join(dir, "crashes"), keepCrashes)
	prune(filepath.Join(dir, "hangs"), keepHangs)
	file := &rotating{path: filepath.Join(dir, "heya.log")}
	logs := &Logs{Dir: dir, Log: slog.New(slog.NewTextHandler(file, &slog.HandlerOptions{Level: slog.LevelInfo})), now: now, file: file}
	if runtime.GOOS == "windows" {
		// slog doesn't return handler errors. Check the file before relying
		// on it for diagnostics from a GUI process without a console.
		probe, err := os.OpenFile(file.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return nil, err
		}
		probe.Close()
	}
	logs.Log.Info("start", "build", build, "pid", os.Getpid())
	if crashErr != nil {
		logs.Log.Error("start crash log", "err", crashErr)
	}
	return logs, nil
}

func startCrashLog(dir, build string, at time.Time) error {
	crash, err := os.OpenFile(filepath.Join(dir, "crash.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer crash.Close()
	fmt.Fprintf(crash, "%s, started %s\n", build, at.UTC().Format(time.RFC3339))
	// The runtime keeps its own copy of the file.
	return debug.SetCrashOutput(crash, debug.CrashOptions{})
}

// Hang writes every goroutine's stack to hangs/, under why, and returns the
// file's path.
func (l *Logs) Hang(why string) (string, error) {
	dir := filepath.Join(l.Dir, "hangs")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, l.now().Format(stamp)+".txt")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	defer file.Close()
	fmt.Fprintf(file, "%s\n%s\n\n", l.now().UTC().Format(time.RFC3339), why)
	if err := pprof.Lookup("goroutine").WriteTo(file, 2); err != nil {
		return "", err
	}
	prune(dir, keepHangs)
	return path, nil
}

// Heap collects, logs the sizes the runtime holds and writes the live
// heap's profile to hangs/ beside the stacks, returning its path.
func (l *Logs) Heap() (string, error) {
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	mib := func(n uint64) string { return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20)) }
	l.Log.Info("heap", "live", mib(m.HeapAlloc), "inuse", mib(m.HeapInuse), "idle", mib(m.HeapIdle),
		"released", mib(m.HeapReleased), "sys", mib(m.Sys), "gcs", m.NumGC)
	dir := filepath.Join(l.Dir, "hangs")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, l.now().Format(stamp)+"-heap.pprof")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if err := pprof.Lookup("heap").WriteTo(file, 0); err != nil {
		return "", err
	}
	prune(dir, keepHangs)
	return path, nil
}

// keepLastCrash moves the last run's crash.log to crashes/ when the
// runtime wrote to it, that is when it holds more than its first line.
func keepLastCrash(dir string, at time.Time) {
	path := filepath.Join(dir, "crash.log")
	file, err := os.Open(path)
	if err != nil {
		return
	}
	reader := bufio.NewReader(file)
	_, _ = reader.ReadString('\n')
	_, err = reader.ReadByte()
	file.Close()
	if err != nil {
		return
	}
	_ = os.Rename(path, filepath.Join(dir, "crashes", at.Format(stamp)+"-crash.log"))
}

// keepSystemCrashes copies the reports macOS wrote for Heya since the last
// look; .ips-seen lists the ones copied, so a report pruned from crashes/
// does not come back.
func keepSystemCrashes(dir, diagnostics string) {
	seenPath := filepath.Join(dir, "crashes", ".ips-seen")
	seen := map[string]bool{}
	if data, err := os.ReadFile(seenPath); err == nil {
		for _, name := range strings.Split(string(data), "\n") {
			seen[name] = name != ""
		}
	}
	entries, err := os.ReadDir(diagnostics)
	if err != nil {
		return
	}
	var added []string
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, "Heya") || !strings.HasSuffix(name, ".ips") || seen[name] || !entry.Type().IsRegular() {
			continue
		}
		data, err := os.ReadFile(filepath.Join(diagnostics, name))
		if err != nil || os.WriteFile(filepath.Join(dir, "crashes", name), data, 0o600) != nil {
			continue
		}
		added = append(added, name)
	}
	if len(added) == 0 {
		return
	}
	file, err := os.OpenFile(seenPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer file.Close()
	for _, name := range added {
		fmt.Fprintln(file, name)
	}
}

// prune keeps a directory's newest keep files, by name, which starts with
// the time each was written; dotfiles stay.
func prune(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var names []string
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), ".") && entry.Type().IsRegular() {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	for len(names) > keep {
		_ = os.Remove(filepath.Join(dir, names[0]))
		names = names[1:]
	}
}

// rotating appends to a file, moving it to path.1 once it passes maxLog.
type rotating struct {
	mu   sync.Mutex
	path string
	file *os.File
	size int64
}

func (r *rotating) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.file == nil {
		file, err := os.OpenFile(r.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return 0, err
		}
		info, _ := file.Stat()
		r.file, r.size = file, 0
		if info != nil {
			r.size = info.Size()
		}
	}
	if r.size+int64(len(p)) > maxLog {
		r.file.Close()
		_ = os.Rename(r.path, r.path+".1")
		file, err := os.OpenFile(r.path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
		if err != nil {
			r.file = nil
			return 0, err
		}
		r.file, r.size = file, 0
	}
	n, err := r.file.Write(p)
	r.size += int64(n)
	return n, err
}

// Discard is a logger that writes nothing, for tests and for a run whose
// logs could not open.
func Discard() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }
