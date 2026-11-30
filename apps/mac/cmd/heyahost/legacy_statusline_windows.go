package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The legacy quota callback writes only claude-rate-limits.json, outside the
// trial snapshot. Match the exact installed invocation before terminating it.
func legacyStatuslineVersion(root, image string, args []string) string {
	engine := filepath.Dir(image)
	version := filepath.Dir(engine)
	if !strings.EqualFold(filepath.Dir(version), filepath.Join(root, "versions")) ||
		!validVersion(filepath.Base(version)) || !strings.EqualFold(filepath.Base(engine), "engine") ||
		!strings.EqualFold(filepath.Base(image), "node.exe") || len(args) != 2 {
		return ""
	}
	samePath := func(arg, path string) bool {
		return filepath.IsAbs(arg) && strings.EqualFold(filepath.Clean(arg), path)
	}
	if !samePath(args[0], image) || !samePath(args[1], filepath.Join(engine, "heya", "src", "agent", "statusline-cli.ts")) {
		return ""
	}
	return filepath.Base(version)
}

func retireLegacyStatusline(root string, pid uint32) error {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE, false, pid)
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) || errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		// A process we cannot terminate still counts as running in the caller.
		return nil
	}
	if err != nil {
		return err
	}
	defer windows.CloseHandle(process)
	// Query image, argv, and terminate through the same handle to guard PID reuse.
	var image [32768]uint16
	size := uint32(len(image))
	if err := windows.QueryFullProcessImageName(process, 0, &image[0], &size); err != nil {
		return nil // Keep waiting when identity is unavailable or the process exited.
	}
	path := windows.UTF16ToString(image[:size])
	args := processCommandArgs(process)
	version := legacyStatuslineVersion(root, path, args)
	if version == "" {
		return nil
	}
	if err := windows.TerminateProcess(process, 0); err != nil {
		return nil // The next scan checks whether it exited.
	}
	updateLog(root, fmt.Sprintf("ended legacy statusline for trial snapshot: version=%s PID=%d", version, pid))
	return nil
}

func processCommandArgs(process windows.Handle) []string {
	const processCommandLineInformation = 60
	// A Windows command line has at most 32767 UTF-16 characters including NUL.
	var buffer [8194]uint64
	var size uint32
	if err := windows.NtQueryInformationProcess(process, processCommandLineInformation,
		unsafe.Pointer(&buffer[0]), uint32(unsafe.Sizeof(buffer)), &size); err != nil {
		return nil
	}
	line := (*windows.NTUnicodeString)(unsafe.Pointer(&buffer[0]))
	start := uintptr(unsafe.Pointer(&buffer[0]))
	data := uintptr(unsafe.Pointer(line.Buffer))
	end := start + uintptr(size)
	if size > uint32(unsafe.Sizeof(buffer)) || data < start+unsafe.Sizeof(*line) || data > end ||
		line.Length == 0 || line.Length%2 != 0 || data%2 != 0 || uintptr(line.Length) > end-data {
		return nil
	}
	args, err := windows.DecomposeCommandLine(windows.UTF16ToString(unsafe.Slice(line.Buffer, int(line.Length)/2)))
	if err != nil {
		return nil
	}
	return args
}
