package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	uninstallQuery     = 0x1000 | syscall.SYNCHRONIZE // PROCESS_QUERY_LIMITED_INFORMATION
	uninstallTerminate = 0x0001
)

type uninstallProcess struct {
	handle       syscall.Handle
	pid          uint32
	image        string
	canTerminate bool
}

func (p uninstallProcess) running() bool {
	status, err := syscall.WaitForSingleObject(p.handle, 0)
	return err != nil || status != syscall.WAIT_OBJECT_0
}

func uninstallImage(root, image string) bool {
	relative, err := filepath.Rel(root, image)
	if err != nil {
		return false
	}
	parts := strings.Split(strings.ToLower(relative), string(filepath.Separator))
	switch parts[0] {
	case "versions", "versions.uninstalling":
		return len(parts) >= 3
	case "tools":
		return len(parts) >= 2
	default:
		return len(parts) == 1 && (strings.EqualFold(relative, hostImage) ||
			strings.HasPrefix(parts[0], hostSwapPrefix) && strings.HasSuffix(parts[0], ".old"))
	}
}

func processUserSID(process syscall.Handle) (string, error) {
	var token syscall.Token
	if err := syscall.OpenProcessToken(process, syscall.TOKEN_QUERY, &token); err != nil {
		return "", err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return "", err
	}
	return user.User.Sid.String()
}

func scanUninstallProcesses(matches func(string) bool, access uint32) ([]uninstallProcess, error) {
	sid, err := processUserSID(syscall.Handle(^uintptr(0))) // GetCurrentProcess pseudo-handle
	if err != nil {
		return nil, err
	}
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer syscall.CloseHandle(snapshot)
	var processes []uninstallProcess
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		pid := entry.ProcessID
		if pid == 0 || pid == uint32(os.Getpid()) {
			continue
		}
		handle, openErr := syscall.OpenProcess(uninstallQuery|access, false, pid)
		canTerminate := access == uninstallTerminate && openErr == nil
		if openErr != nil && access != 0 {
			handle, openErr = syscall.OpenProcess(uninstallQuery, false, pid)
		}
		if openErr != nil {
			continue
		}
		image, imageErr := processImageFromHandle(handle)
		if imageErr == nil && matches(image) {
			if owner, ownerErr := processUserSID(handle); ownerErr == nil && owner == sid {
				processes = append(processes, uninstallProcess{handle, pid, image, canTerminate})
				continue
			}
		}
		syscall.CloseHandle(handle)
	}
	if errors.Is(err, syscall.ERROR_NO_MORE_FILES) {
		err = nil
	}
	return processes, err
}

func possibleHeyaHolder(image string) bool {
	name := strings.ToLower(filepath.Base(image))
	switch name {
	case "herdr-core.exe", "hc.exe", "node.exe", "claude.exe":
		return true
	}
	return strings.HasPrefix(name, "codex") && strings.HasSuffix(name, ".exe")
}

func uninstallSharingError(err error) bool {
	return errors.Is(err, syscall.ERROR_ACCESS_DENIED) || errors.Is(err, syscall.Errno(32)) || errors.Is(err, syscall.Errno(33))
}

func uninstallDataRenameError(root string, cause error) error {
	if !uninstallSharingError(cause) {
		return uninstallFileError(root, cause)
	}
	processes, err := scanUninstallProcesses(possibleHeyaHolder, 0)
	defer closeUninstallHandles(processes)
	for _, p := range processes {
		if p.running() {
			fmt.Fprintf(os.Stderr, "possible HEYA_HOME holder PID %d image %q\n", p.pid, p.image)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "scan for possible HEYA_HOME holders:", err)
	}
	if holders := survivingUninstallImages(processes); len(holders) != 0 {
		return &uninstallBlocked{holders: holders, cause: cause}
	}
	return uninstallFileError(root, cause)
}

func closeUninstallHandles(processes []uninstallProcess) {
	for _, p := range processes {
		syscall.CloseHandle(p.handle)
	}
}

var uninstallUser32 = syscall.NewLazyDLL("user32.dll")
var uninstallWindowPID = uninstallUser32.NewProc("GetWindowThreadProcessId")
var uninstallPostMessage = uninstallUser32.NewProc("PostMessageW")

var uninstallWindowsMu sync.Mutex
var uninstallWindowTargets map[uint32]uninstallProcess

func requestUninstallExit(processes []uninstallProcess) {
	if len(processes) == 0 {
		return
	}
	// EnumWindows calls back synchronously in the uninstaller's session.
	// Open process handles pin the identities while we address windows by PID.
	uninstallWindowsMu.Lock()
	defer uninstallWindowsMu.Unlock()
	uninstallWindowTargets = make(map[uint32]uninstallProcess, len(processes))
	defer func() { uninstallWindowTargets = nil }()
	for _, p := range processes {
		uninstallWindowTargets[p.pid] = p
	}
	uninstallUser32.NewProc("EnumWindows").Call(uninstallWindowCallback, 0)
}

var uninstallWindowCallback = syscall.NewCallback(func(window, _ uintptr) uintptr {
	var pid uint32
	thread, _, _ := uninstallWindowPID.Call(window, uintptr(unsafe.Pointer(&pid)))
	if p, found := uninstallWindowTargets[pid]; thread != 0 && found && p.running() {
		uninstallPostMessage.Call(window, 0x0010, 0, 0) // WM_CLOSE
	}
	return 1
})

func waitUninstallExit(processes []uninstallProcess, limit time.Duration) {
	deadline := time.Now().Add(limit)
	for _, p := range processes {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			break
		}
		_, _ = syscall.WaitForSingleObject(p.handle, uint32(remaining.Milliseconds()))
	}
}

func stopUninstallProcesses(root string) error {
	processes, err := scanUninstallProcesses(func(image string) bool { return uninstallImage(root, image) }, uninstallTerminate)
	defer closeUninstallHandles(processes)
	if err != nil {
		return err
	}
	return closeUninstallProcesses(processes, 3*time.Second, 2*time.Second)
}

func closeUninstallProcesses(processes []uninstallProcess, grace, forced time.Duration) error {
	for _, p := range processes {
		fmt.Fprintf(os.Stderr, "stop PID %d image %q\n", p.pid, p.image)
	}
	requestUninstallExit(processes)
	waitUninstallExit(processes, grace)
	for _, p := range processes {
		if !p.running() {
			fmt.Fprintf(os.Stderr, "exited PID %d\n", p.pid)
			continue
		}
		if p.canTerminate {
			// The handle used for path and SID checks is also the one used
			// to terminate. Any survivor is reported below.
			if err := syscall.TerminateProcess(p.handle, 1); err == nil {
				fmt.Fprintf(os.Stderr, "terminated PID %d image %q\n", p.pid, p.image)
			}
		}
	}
	waitUninstallExit(processes, forced)
	if holders := survivingUninstallImages(processes); len(holders) != 0 {
		return &uninstallBlocked{holders: holders}
	}
	return nil
}

func survivingUninstallImages(processes []uninstallProcess) []string {
	var holders []string
	for _, p := range processes {
		if p.running() {
			holders = append(holders, fmt.Sprintf("%s (PID %d)", filepath.Base(p.image), p.pid))
		}
	}
	return holders
}

type uninstallBlocked struct {
	holders []string
	cause   error
}

func (e *uninstallBlocked) Error() string {
	message := "close the listed programs, then retry uninstall: " + strings.Join(e.holders, ", ")
	if e.cause != nil {
		message += fmt.Sprintf("; %v", e.cause)
	}
	return message
}

func (e *uninstallBlocked) Unwrap() error { return e.cause }

func uninstallFileError(root string, cause error) error {
	processes, scanErr := scanUninstallProcesses(func(image string) bool { return uninstallImage(root, image) }, 0)
	defer closeUninstallHandles(processes)
	if holders := survivingUninstallImages(processes); len(holders) != 0 {
		return &uninstallBlocked{holders: holders, cause: cause}
	}
	// A program outside the installation (for example security software)
	// can also hold an image open. Query Restart Manager without asking it
	// to close anything.
	var paths []string
	var pathErr *os.PathError
	if errors.As(cause, &pathErr) {
		path := pathErr.Path
		if !filepath.IsAbs(path) {
			path = filepath.Join(root, path)
		}
		relative, err := filepath.Rel(root, path)
		if err == nil && relative != "." && relative != ".." &&
			!strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			safe := true
			for dir := filepath.Dir(path); !strings.EqualFold(dir, root); dir = filepath.Dir(dir) {
				if dir == filepath.Dir(dir) || checkPath(dir, true) != nil {
					safe = false
					break
				}
			}
			if safe {
				paths = append(paths, path)
			}
		}
	}
	for _, name := range []string{"versions", "versions.uninstalling"} {
		tree := filepath.Join(root, name)
		if checkPath(tree, true) != nil {
			continue
		}
		entries, _ := os.ReadDir(tree)
		for _, entry := range entries {
			dir := filepath.Join(tree, entry.Name())
			if checkPath(dir, true) != nil {
				continue
			}
			paths = append(paths, filepath.Join(dir, "Heya.exe"))
			if engine := filepath.Join(dir, "engine"); checkPath(engine, true) == nil {
				paths = append(paths, filepath.Join(engine, "node.exe"))
			}
		}
	}
	if holders, err := hostFileUsers(paths); len(holders) != 0 {
		return &uninstallBlocked{holders: holders, cause: cause}
	} else {
		scanErr = errors.Join(scanErr, err)
	}
	return fmt.Errorf("uninstall files: %w; close programs using the installation and retry; no locking process identified", errors.Join(cause, scanErr))
}
