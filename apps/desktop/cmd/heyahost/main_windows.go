package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"heya/apps/desktop/internal/legacybrand"
	"heya/apps/desktop/internal/wininstall"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"heya/apps/desktop/locales"
)

var checkPath = wininstall.CheckPath

func validateService(home, key string) error {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return fmt.Errorf("%s: %w", locales.HeyaHostOpenToken(), err)
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return fmt.Errorf("%s: %w", locales.HeyaHostReadToken(), err)
	}
	sid, err := user.User.Sid.String()
	if err != nil {
		return err
	}
	digest := sha256.Sum256([]byte(sid))
	if hex.EncodeToString(digest[:16]) != key {
		return errors.New(locales.HeyaHostInstallKeyMismatch())
	}
	runtime := filepath.Join(home, "runtime")
	for _, dir := range []string{home, runtime} {
		if err := checkPath(dir, true); err != nil {
			return err
		}
	}
	path := filepath.Join(runtime, "windows-install.json")
	if err := checkPath(path, false); err != nil {
		return err
	}
	data, err := readSmallFile(path)
	if err != nil {
		return err
	}
	var record struct {
		Version  int
		SID      string
		HeyaHome string
	}
	if err := json.Unmarshal(data, &record); err != nil || record.Version != 1 ||
		record.SID != sid || !strings.EqualFold(record.HeyaHome, home) {
		return errors.New(locales.HeyaHostInstallRecordMismatch())
	}
	return nil
}

func run(args []string) error {
	if len(args) == 0 {
		args = []string{"desktop"}
	}
	local := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(local) {
		return errors.New(locales.HeyaHostLocalAppDataMustBeAbsolute())
	}
	root := filepath.Join(local, "Heya")
	switch args[0] {
	case "setup-root":
		if len(args) == 1 {
			return ensureInstallRoot(root)
		}
	case "setup-activate":
		if len(args) == 3 {
			return setupActivate(root, args[1], args[2])
		}
	case "install-service", "uninstall-service":
		if len(args) == 1 || len(args) == 2 && userSID.MatchString(args[1]) {
			var expectedSID string
			if len(args) == 2 {
				expectedSID = args[1]
			}
			verb, _, _ := strings.Cut(args[0], "-")
			return setupService(root, verb, expectedSID, false)
		}
	case "setup-remove":
		deleteData, err := removeDataOption(args[1:])
		if err != nil {
			return err
		}
		return removeInstallation(root, deleteData)
	case "agent-hook", "read-key-file", "read-secret":
		return runSessionCommand(root, args)
	case "update":
		if len(args) == 1 {
			return updateInstalled(root)
		}
	case "service", "desktop", "doctor":
		if checkPath(root, true) == nil {
			cleanOldHostImages(root)
		}
		return runActive(root, args)
	}
	return errors.New(locales.HeyaHostUsage())
}

func runActive(root string, args []string) error {
	if args[0] == "service" && len(args) != 2 {
		return errors.New(locales.HeyaHostServiceUsage())
	}
	deferred := args[0] == "desktop" && len(args) == 2 && args[1] == "autostart-deferred"
	if args[0] != "service" && len(args) != 1 && !deferred {
		return errors.New(locales.HeyaHostCommandUsage(args[0]))
	}
	if args[0] == "service" {
		return runService(root, args[1])
	}
	var unlock func()
	if args[0] == "desktop" {
		if err := checkPath(root, true); err != nil {
			return err
		}
		var err error
		unlock, err = waitHostFile(root, "desktop.lock", 30*time.Second)
		if err != nil {
			return err
		}
		defer func() {
			if unlock != nil {
				unlock()
			}
		}()
	}
	found, err := locate(root, checkPath)
	if err != nil {
		return err
	}
	switch args[0] {
	case "doctor":
		return json.NewEncoder(os.Stdout).Encode(found)
	case "desktop":
		updateReady := false
		if pid, err := installedDesktopPID(root); err == nil && pid != 0 {
			if image, err := processImage(pid); err == nil {
				updateReady = !strings.EqualFold(image, found.Desktop)
			}
		}
		if err := checkPath(found.Desktop, false); err != nil {
			return err
		}
		cmd := exec.Command(found.Desktop)
		cmd.Dir = found.Directory
		if err := cmd.Start(); err != nil {
			return err
		}
		if err := cmd.Process.Release(); err != nil {
			return err
		}
		unlock()
		unlock = nil
		if deferred {
			showDesktopNotice(locales.HeyaHostAutostartDeferred())
		} else if updateReady {
			showDesktopNotice(locales.HeyaHostDesktopUpdateReady())
		}
		return nil
	}
	return errors.New(locales.HeyaHostUsage())
}

func showDesktopNotice(notice string) {
	message, _ := syscall.UTF16PtrFromString(notice)
	title, _ := syscall.UTF16PtrFromString("Heya")
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0,
		uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(title)), 0x40)
}

// nsExec captures a bounded string. With the installer-only switch, append
// directly to a fixed per-user file so child stdout/stderr stay intact.
func installerArgs(args []string) ([]string, string) {
	if len(args) < 2 {
		return args, ""
	}
	flag := args[len(args)-1]
	switch args[0] {
	case "setup-root", "setup-activate", "install-service":
		if flag == "--installer-log=install" {
			return args[:len(args)-1], "install.log"
		}
	case "setup-remove", "uninstall-service":
		if flag == "--installer-log=uninstall" {
			return args[:len(args)-1], "Heya-uninstall.log"
		}
	}
	return args, ""
}

func openInstallerLog(local, name string) (*os.File, error) {
	if name == "Heya-uninstall.log" {
		return openUninstallLog()
	}
	if !filepath.IsAbs(local) {
		return nil, errors.New(locales.HeyaHostLocalAppDataMustBeAbsolute())
	}
	root := filepath.Join(local, "Heya")
	if err := checkPath(local, true); err != nil {
		return nil, err
	}
	if err := checkPath(root, true); err != nil {
		return nil, err
	}
	path := filepath.Join(root, name)
	if err := checkPath(path, false); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
}

func hostExitCode(rawArgs []string) int {
	args, logName := installerArgs(rawArgs)
	installerOutput := os.Stdout
	local := os.Getenv("LOCALAPPDATA")
	var err error
	// Run setup-root before opening the log inside the newly created root.
	rootCommand := len(args) > 0 && args[0] == "setup-root"
	if rootCommand {
		err = run(args)
	}
	if logName != "" {
		file, logErr := openInstallerLog(local, logName)
		if logErr != nil {
			fmt.Fprintln(os.Stderr, "HeyaHost: open installer log:", logErr)
			if logName == "Heya-uninstall.log" {
				return 1
			}
		} else {
			stdout, stderr := os.Stdout, os.Stderr
			os.Stdout, os.Stderr = file, file
			defer func() {
				os.Stdout, os.Stderr = stdout, stderr
				if closeErr := file.Close(); closeErr != nil {
					fmt.Fprintln(os.Stderr, "HeyaHost: close installer log:", closeErr)
				}
			}()
		}
	}
	if !rootCommand {
		err = run(args)
	}
	if err == nil {
		return 0
	}
	var child *exec.ExitError
	if len(args) > 0 {
		switch args[0] {
		case "setup-root", "setup-activate", "setup-remove", "install-service", "uninstall-service":
			fmt.Fprintf(os.Stderr, "HeyaHost: %s at %q: %v\n", args[0], filepath.Join(local, "Heya"), err)
			var code syscall.Errno
			if errors.As(err, &code) {
				fmt.Fprintf(os.Stderr, "Win32 error code: %d\n", uint32(code))
			}
		default:
			if !errors.As(err, &child) {
				fmt.Fprintln(os.Stderr, "HeyaHost:", err)
			}
		}
	}
	var blocked *uninstallBlocked
	if len(args) > 0 && args[0] == "setup-remove" && errors.As(err, &blocked) {
		fmt.Fprintln(installerOutput, strings.Join(blocked.holders, ", "))
		return 24
	}
	if errors.Is(err, errDesktopRunning) {
		return 23 // Setup asks the user to close the desktop and retry.
	}
	if len(args) > 0 && args[0] == "setup-remove" {
		return 1
	}
	if errors.As(err, &child) {
		return child.ExitCode()
	}
	return 1
}

func main() {
	// A scheduled GUI Host may have no console handles. Keep redirected
	// handles (installer, hooks and tests) and use NUL for missing streams.
	for _, stream := range []struct {
		id   int
		file **os.File
	}{
		{syscall.STD_INPUT_HANDLE, &os.Stdin},
		{syscall.STD_OUTPUT_HANDLE, &os.Stdout},
		{syscall.STD_ERROR_HANDLE, &os.Stderr},
	} {
		handle, err := syscall.GetStdHandle(stream.id)
		if err == nil && handle != 0 && handle != syscall.InvalidHandle {
			continue
		}
		if file, err := os.OpenFile(os.DevNull, os.O_RDWR, 0); err == nil {
			*stream.file = file
		}
	}
	legacybrand.Environment()
	os.Exit(hostExitCode(os.Args[1:]))
}
