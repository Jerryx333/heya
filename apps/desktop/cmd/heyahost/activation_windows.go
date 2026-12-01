package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const trialTimeout = 2 * time.Minute
const exitForUpdate = 75

var lockFileEx = syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx")

func lockUpdate(root string) (func(), error) {
	return lockHostFile(root, "update.lock")
}

func lockHostFile(root, nameOfLock string) (func(), error) {
	path := filepath.Join(root, nameOfLock)
	if err := checkPath(path, false); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_ALWAYS, 0x00200000, 0)
	if err != nil {
		return nil, err
	}
	var info syscall.ByHandleFileInformation
	if err := syscall.GetFileInformationByHandle(handle, &info); err != nil ||
		info.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.NumberOfLinks != 1 {
		syscall.CloseHandle(handle)
		return nil, fmt.Errorf("invalid update lock file")
	}
	var overlapped syscall.Overlapped
	ok, _, lockErr := lockFileEx.Call(uintptr(handle), 3, 0, 1, 0, uintptr(unsafe.Pointer(&overlapped)))
	if ok == 0 {
		syscall.CloseHandle(handle)
		return nil, fmt.Errorf("acquire update lock: %w", lockErr)
	}
	return func() { syscall.CloseHandle(handle) }, nil
}

func storeActivation(root string, state activation) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	if _, err := parseActivation(data); err != nil {
		return err
	}
	return atomicInstallFile(filepath.Join(root, "active.json"), bytes.NewReader(data))
}

func launchSupervisor(found installation, trial string) (*exec.Cmd, func(), <-chan error, error) {
	cmd := exec.Command(found.Node, found.Bootstrap, "service", "run",
		base64.RawURLEncoding.EncodeToString([]byte(found.HeyaHome)))
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	cmd.Dir = filepath.Dir(found.HeyaHome)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "NODE_COMPILE_CACHE=", "HEYA_HEYA_HOST=1", "HEYA_HEYA_TRIAL="+trial, "HEYA_HEYA_TRIAL_VERSION="+filepath.Base(found.Directory))
	control, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, nil, err
	}
	closeControl := func() { control.Close() }
	if err := cmd.Start(); err != nil {
		closeControl()
		return nil, nil, nil, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	return cmd, closeControl, done, nil
}

func trialReady(home string, supervisor int, trial string) bool {
	path := filepath.Join(home, "runtime", "windows-supervisor.json")
	if checkPath(path, false) != nil {
		return false
	}
	data, err := readSmallFile(path)
	if err != nil {
		return false
	}
	var status struct {
		Supervisor  struct{ PID int }
		DaemonReady bool
		HcReady     bool
		TrialReady  string
	}
	return json.Unmarshal(data, &status) == nil && status.Supervisor.PID == supervisor &&
		status.DaemonReady && status.HcReady && status.TrialReady == trial
}

func runService(root, key string) error {
	stop := make(chan struct{})
	defer close(stop)
	started := false
	for {
		done, closeControl, err := selectSupervisor(root, key)
		if err != nil {
			return err
		}
		if !started && windowsUpdatePublicKey != "" {
			started = true
			go watchUpdates(root, stop)
		}
		err = <-done
		closeControl()
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != exitForUpdate {
			return err
		}
	}
}

func selectSupervisor(root, key string) (<-chan error, func(), error) {
	unlock, err := waitUpdateLock(root)
	if err != nil {
		return nil, nil, err
	}
	defer unlock()
	found, err := locate(root, checkPath)
	if err != nil {
		return nil, nil, err
	}
	if err := validateService(found.HeyaHome, key); err != nil {
		return nil, nil, err
	}
	if id := pendingID(found.Activation); id != "" && (found.Testing || found.RetryAfter <= time.Now().Unix()) {
		done, closeControl, err := tryPending(root, found, id)
		if err != nil || done != nil {
			return done, closeControl, err
		}
	}
	_, closeControl, done, err := launchSupervisor(found, "")
	return done, closeControl, err
}

func tryPending(root string, stable installation, id string) (<-chan error, func(), error) {
	state := stable.Activation
	interrupted := state.Testing
	state.Testing = true
	timedOut := false
	if !interrupted {
		if err := saveTrial(root); err != nil {
			next, transitionErr := deferTrial(state, time.Now())
			if transitionErr != nil {
				return nil, nil, transitionErr
			}
			updateLog(root, fmt.Sprintf("candidate %s: prepare trial snapshot attempt %d/%d: %v; retryAfter=%d, active=%s",
				id, state.RetryCount+1, trialAttempts, err, next.RetryAfter, next.Active))
			return nil, nil, storeActivation(root, next)
		}
		state.TrialSnapshot = true
		if err := storeActivation(root, state); err != nil {
			return nil, nil, err
		}
	}
	candidate, fault := locateVersion(root, state, id, checkPath)
	if interrupted {
		fault = fmt.Errorf("previous Host stopped during activation")
	}
	if fault == nil {
		_, fault = verifyRelease(candidate.Directory, id, checkPath)
	}
	if fault == nil {
		trial := rand.Text()
		cmd, closeControl, done, err := launchSupervisor(candidate, trial)
		fault = err
		if err == nil {
			healthy, exited := waitForTrial(candidate.HeyaHome, cmd.Process.Pid, trial, done)
			if healthy {
				next, err := finishTrial(state, true)
				if err == nil {
					err = storeActivation(root, next)
				}
				if err == nil {
					discardTrial(root)
					pruneVersions(root, next)
					return done, closeControl, nil
				}
				fault = err
			} else {
				timedOut = !exited
				fault = fmt.Errorf("candidate exited before readiness")
				if timedOut {
					fault = fmt.Errorf("candidate readiness timed out after %s", trialTimeout)
				}
			}
			closeControl()
			if !exited {
				select {
				case <-done:
				case <-time.After(5 * time.Second):
					_ = cmd.Process.Kill()
					<-done
				}
			}
			// The daemon exits on supervisor IPC disconnect. Refuse a second writer until
			// the existing supervisor startup checks can acquire the shared daemon lock.
		}
	}
	if err := recoverTrialData(root, state); err != nil {
		return nil, nil, err
	}
	next, err := finishTrial(state, false)
	if timedOut {
		next, err = deferTrial(state, time.Now())
	}
	if err != nil {
		return nil, nil, err
	}
	if err := storeActivation(root, next); err != nil {
		return nil, nil, err
	}
	discardTrial(root)
	updateLog(root, fmt.Sprintf("candidate %s failed: %v; starting %s", id, fault, state.Active))
	pruneVersions(root, next)
	return nil, nil, nil
}

func waitForTrial(home string, pid int, trial string, done <-chan error) (healthy, exited bool) {
	timer := time.NewTimer(trialTimeout)
	defer timer.Stop()
	var since time.Time
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-done:
			return false, true
		case <-timer.C:
			return false, false
		case now := <-tick.C:
			if !trialReady(home, pid, trial) {
				since = time.Time{}
				continue
			}
			if since.IsZero() {
				since = now
				continue
			}
			if now.Sub(since) >= 2*time.Second {
				select {
				case <-done:
					return false, true
				default:
					return true, false
				}
			}
		}
	}
}

func updateLog(root, line string) {
	file, err := openInstallerLog(filepath.Dir(root), "update.log")
	if err != nil {
		fmt.Fprintln(os.Stderr, "HeyaHost update:", line, err)
		return
	}
	defer file.Close()
	fmt.Fprintln(file, time.Now().UTC().Format(time.RFC3339), line)
}

var installedReleaseID = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?-[a-f0-9]{40}$`)

func pruneVersions(root string, state activation) {
	unlock, err := lockHostFile(root, "desktop.lock")
	if err != nil {
		return
	}
	defer unlock()
	versions := filepath.Join(root, "versions")
	entries, err := os.ReadDir(versions)
	if err != nil {
		updateLog(root, err.Error())
		return
	}
	for _, entry := range entries {
		id := entry.Name()
		if !installedReleaseID.MatchString(id) || !validVersion(id) || retainVersion(state, id) {
			continue
		}
		path := filepath.Join(versions, id)
		if _, err := verifyRelease(path, id, checkPath); err != nil {
			updateLog(root, fmt.Sprintf("skip unverified version %s: %v", id, err))
			continue
		}
		if running, err := versionProcesses(path, ""); err != nil || running {
			updateLog(root, fmt.Sprintf("keep version %s: running image or process check unavailable", id))
			continue
		}
		if referenced, err := versionReferenced(root, id); err != nil || referenced {
			updateLog(root, fmt.Sprintf("keep version %s: persistent command references it or reference check unavailable", id))
			continue
		}
		if err := os.RemoveAll(path); err != nil {
			updateLog(root, err.Error())
		}
	}
}

// These are the installation settings and the per-session Claude settings
// written by heya. A retired release can still own a hook or key reader path.
func versionReferenced(root, id string) (bool, error) {
	home := filepath.Join(root, "heya")
	agent := filepath.Join(home, "agent")
	files := []string{filepath.Join(home, "config.json")}
	if err := checkPath(agent, true); err == nil {
		entries, err := os.ReadDir(agent)
		if err != nil {
			return false, err
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), "claude-settings-") && strings.HasSuffix(entry.Name(), ".json") {
				files = append(files, filepath.Join(agent, entry.Name()))
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	version := "/versions/" + strings.ToLower(id) + "/"
	for _, path := range files {
		if err := checkPath(path, false); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return false, err
		}
		file, err := os.Open(path)
		if err != nil {
			return false, err
		}
		const limit = 4 << 20
		data, err := io.ReadAll(io.LimitReader(file, limit+1))
		file.Close()
		if err != nil || len(data) > limit {
			return false, fmt.Errorf("could not verify bounded version references")
		}
		normalized := strings.Join(strings.FieldsFunc(strings.ToLower(string(data)),
			func(r rune) bool { return r == '/' || r == '\\' }), "/")
		if strings.Contains("/"+normalized+"/", version) {
			return true, nil
		}
	}
	return false, nil
}

func waitUpdateLock(root string) (func(), error) {
	return waitHostFile(root, "update.lock", 15*time.Minute)
}

func waitHostFile(root, name string, timeout time.Duration) (func(), error) {
	deadline := time.Now().Add(timeout)
	for {
		unlock, err := lockHostFile(root, name)
		const lockViolation = syscall.Errno(33)
		remaining := time.Until(deadline)
		if !errors.Is(err, lockViolation) || remaining <= 0 {
			return unlock, err
		}
		time.Sleep(min(time.Second, remaining))
	}
}
