package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var queryImage = syscall.NewLazyDLL("kernel32.dll").NewProc("QueryFullProcessImageNameW")

func versionProcesses(directory string, trialRoot string) (bool, error) {
	nodeOnly := trialRoot != ""
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return false, err
	}
	defer syscall.CloseHandle(snapshot)
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		name := syscall.UTF16ToString(entry.ExeFile[:])
		// Existing Codex sessions may hold pre-Host version-specific -c paths.
		if !nodeOnly && strings.HasPrefix(strings.ToLower(name), "codex") && strings.HasSuffix(strings.ToLower(name), ".exe") {
			return true, nil
		}
		if !strings.EqualFold(name, "node.exe") && (nodeOnly || !strings.EqualFold(name, "Heya.exe")) {
			continue
		}
		image, err := processImage(entry.ProcessID)
		if errors.Is(err, syscall.ERROR_ACCESS_DENIED) || errors.Is(err, syscall.Errno(87)) {
			// Other users' processes are inaccessible. A terminated PID can
			// disappear between the system snapshot and OpenProcess.
			continue
		}
		if err != nil {
			return false, err
		}
		relative, err := filepath.Rel(directory, image)
		if err == nil && relative != ".." && !strings.HasPrefix(relative, "..\\") {
			if nodeOnly {
				if err := retireLegacyStatusline(trialRoot, entry.ProcessID); err != nil {
					return false, err
				}
			}
			return true, nil
		}
	}
	if errors.Is(err, syscall.ERROR_NO_MORE_FILES) {
		return false, nil
	}
	return false, err
}

// Find a desktop from this installation, including a version older than active.
func installedDesktopPID(root string) (uint32, error) {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0, err
	}
	defer syscall.CloseHandle(snapshot)
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		if !strings.EqualFold(syscall.UTF16ToString(entry.ExeFile[:]), "Heya.exe") {
			continue
		}
		image, queryErr := processImage(entry.ProcessID)
		if errors.Is(queryErr, syscall.ERROR_ACCESS_DENIED) || errors.Is(queryErr, syscall.Errno(87)) {
			// Another user's process or one that exited after the snapshot.
			continue
		}
		if queryErr != nil {
			return 0, queryErr
		}
		version := filepath.Dir(image)
		if strings.EqualFold(filepath.Dir(version), filepath.Join(root, "versions")) && validVersion(filepath.Base(version)) {
			return entry.ProcessID, nil
		}
	}
	if errors.Is(err, syscall.ERROR_NO_MORE_FILES) {
		return 0, nil
	}
	return 0, err
}

func processImage(pid uint32) (string, error) {
	const queryLimitedInformation = 0x1000
	process, err := syscall.OpenProcess(queryLimitedInformation, false, pid)
	if err != nil {
		return "", err
	}
	defer syscall.CloseHandle(process)
	return processImageFromHandle(process)
}

func processImageFromHandle(process syscall.Handle) (string, error) {
	var buffer [32768]uint16
	size := uint32(len(buffer))
	ok, _, err := queryImage.Call(uintptr(process), 0, uintptr(unsafe.Pointer(&buffer[0])), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return "", err
	}
	return syscall.UTF16ToString(buffer[:size]), nil
}

func runningHostImages(target string) string {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return fmt.Sprintf("unavailable (%v)", err)
	}
	defer syscall.CloseHandle(snapshot)
	var images []string
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		name := strings.ToLower(syscall.UTF16ToString(entry.ExeFile[:]))
		if name != strings.ToLower(hostImage) && !(strings.HasPrefix(name, hostSwapPrefix) && strings.HasSuffix(name, ".old")) {
			continue
		}
		path, queryErr := processImage(entry.ProcessID)
		if queryErr != nil {
			if !errors.Is(queryErr, syscall.Errno(87)) {
				images = append(images, fmt.Sprintf("%s PID %d (path unavailable)", name, entry.ProcessID))
			}
			continue
		}
		if strings.EqualFold(path, target) || strings.EqualFold(filepath.Dir(path), filepath.Dir(target)) &&
			strings.HasPrefix(strings.ToLower(filepath.Base(path)), hostSwapPrefix) {
			images = append(images, fmt.Sprintf("%s PID %d", filepath.Base(path), entry.ProcessID))
		}
	}
	if !errors.Is(err, syscall.ERROR_NO_MORE_FILES) {
		images = append(images, fmt.Sprintf("process enumeration incomplete (%v)", err))
	}
	if len(images) == 0 {
		return "none identified"
	}
	return strings.Join(images, ", ")
}

// Query Restart Manager without requesting any shutdown or restart.
func hostFileUsers(paths []string) ([]string, error) {
	var files []*uint16
	for _, path := range paths {
		if checkPath(path, false) != nil {
			continue
		}
		name, err := syscall.UTF16PtrFromString(path)
		if err != nil {
			return nil, err
		}
		files = append(files, name)
	}
	if len(files) == 0 {
		return nil, nil
	}
	var system [32768]uint16
	length, _, err := syscall.NewLazyDLL("kernel32.dll").NewProc("GetSystemDirectoryW").
		Call(uintptr(unsafe.Pointer(&system[0])), uintptr(len(system)))
	if length == 0 || length >= uintptr(len(system)) {
		return nil, fmt.Errorf("GetSystemDirectoryW: %w", err)
	}
	dll := syscall.NewLazyDLL(filepath.Join(syscall.UTF16ToString(system[:length]), "rstrtmgr.dll"))
	if err := dll.Load(); err != nil {
		return nil, err
	}
	var session uint32
	var key [33]uint16
	code, _, _ := dll.NewProc("RmStartSession").Call(uintptr(unsafe.Pointer(&session)), 0, uintptr(unsafe.Pointer(&key[0])))
	if code != 0 {
		return nil, syscall.Errno(code)
	}
	defer dll.NewProc("RmEndSession").Call(uintptr(session))
	code, _, _ = dll.NewProc("RmRegisterResources").Call(uintptr(session), uintptr(len(files)),
		uintptr(unsafe.Pointer(&files[0])), 0, 0, 0, 0)
	if code != 0 {
		return nil, syscall.Errno(code)
	}

	type processInfo struct {
		PID                               uint32
		Start                             syscall.Filetime
		Name                              [256]uint16
		Service                           [64]uint16
		Type, Status, Session, CanRestart uint32
	}
	var entries [32]processInfo
	var needed, reasons uint32
	size := uint32(len(entries))
	code, _, _ = dll.NewProc("RmGetList").Call(uintptr(session), uintptr(unsafe.Pointer(&needed)),
		uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&entries[0])), uintptr(unsafe.Pointer(&reasons)))
	if code != 0 {
		return nil, syscall.Errno(code)
	}
	var holders []string
	for _, entry := range entries[:size] {
		name := syscall.UTF16ToString(entry.Name[:])
		if image, err := processImage(entry.PID); err == nil {
			name = filepath.Base(image)
		}
		holders = append(holders, fmt.Sprintf("%q PID %d", name, entry.PID))
	}
	if len(holders) == 0 {
		return nil, nil
	}
	return holders, nil
}
