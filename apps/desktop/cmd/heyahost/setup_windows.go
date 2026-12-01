package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	moveFileEx         = syscall.NewLazyDLL("kernel32.dll").NewProc("MoveFileExW")
	shellExecuteEx     = syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteExW")
	getExitCodeProcess = syscall.NewLazyDLL("kernel32.dll").NewProc("GetExitCodeProcess")
)

func ensureInstallRoot(root string) error {
	if _, err := os.Lstat(filepath.Join(root, "versions.uninstalling")); err == nil {
		return fmt.Errorf("check %q: finish uninstalling Heya before installing again", filepath.Join(root, "versions.uninstalling"))
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := checkPath(filepath.Dir(root), true); err != nil {
		return err
	}
	for _, dir := range []string{root, filepath.Join(root, "versions")} {
		if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if err := checkPath(dir, true); err != nil {
			return err
		}
	}
	return nil
}

func atomicInstallFile(target string, src io.Reader) error {
	if err := checkPath(target, false); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	staged, err := stageInstallFile(target, ".heya-install-", src)
	if err != nil {
		return err
	}
	defer os.Remove(staged)
	return moveInstallFile(staged, target, true)
}

func stageInstallFile(target, prefix string, src io.Reader) (string, error) {
	tmp, err := os.CreateTemp(filepath.Dir(target), prefix)
	if err != nil {
		return "", err
	}
	_, err = io.Copy(tmp, src)
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return tmp.Name(), nil
}

func moveInstallFile(source, target string, replace bool) error {
	from, err := syscall.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	flags := uintptr(0x8) // MOVEFILE_WRITE_THROUGH
	if replace {
		flags |= 0x1 // MOVEFILE_REPLACE_EXISTING
	}
	ok, _, err := moveFileEx.Call(uintptr(unsafe.Pointer(from)), uintptr(unsafe.Pointer(to)), flags)
	if ok == 0 {
		return err
	}
	return nil
}

var errDesktopRunning = errors.New("exit the Heya desktop app before installing")

func setupActivate(root, stage, id string) error {
	prior, priorErr := locate(root, checkPath)
	if err := activateRelease(root, stage, id); err != nil {
		return err
	}
	if priorErr != nil || strings.EqualFold(filepath.Base(prior.Directory), id) {
		return nil
	}
	found, err := locate(root, checkPath)
	if err == nil {
		err = runSetupHeya(found, "daemon", "restart", "--if-idle")
	}
	if err != nil {
		// Activation is committed. Service setup can start a stopped task;
		// a running supervisor also notices the active release on its next check.
		fmt.Fprintf(os.Stderr, "setup-activate: request idle restart: %v\n", err)
	}
	return nil
}

func activateRelease(root, stage, id string) error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	return activateReleaseWithHost(root, stage, id, executable, moveInstallFile)
}

func activateReleaseWithHost(root, stage, id, executable string, move func(string, string, bool) error) (result error) {
	if !validVersion(id) || !strings.EqualFold(filepath.Dir(stage), filepath.Join(root, "versions")) ||
		!strings.HasSuffix(strings.ToLower(stage), ".tmp") {
		return fmt.Errorf("validate staging path %q and release ID %q: invalid input", stage, id)
	}
	if err := ensureInstallRoot(root); err != nil {
		return err
	}
	if err := checkPath(stage, true); err != nil {
		return err
	}
	unlock, err := waitUpdateLock(root)
	if err != nil {
		return err
	}
	defer unlock()
	// The stable Host launcher uses the same lock while it selects and starts a version.
	unlockDesktop, err := waitHostFile(root, "desktop.lock", 30*time.Second)
	if err != nil {
		return err
	}
	defer unlockDesktop()
	pid, err := installedDesktopPID(root)
	if err != nil {
		return err
	}
	if pid != 0 {
		return fmt.Errorf("%w (PID %d)", errDesktopRunning, pid)
	}
	incoming, err := verifyRelease(stage, id, checkPath)
	if err != nil {
		return fmt.Errorf("verify staged release %q: %w", stage, err)
	}
	active := filepath.Join(root, "active.json")
	var prior activation
	next := struct {
		Active     string   `json:"active"`
		Previous   *string  `json:"previous"`
		Pending    *string  `json:"pending"`
		Failed     []string `json:"failed,omitempty"`
		Generation uint64   `json:"generation"`
	}{Active: id, Generation: 1}
	if err := checkPath(active, false); err == nil {
		data, err := readSmallFile(active)
		if err != nil {
			return err
		}
		prior, err = parseActivation(data)
		if err != nil {
			return fmt.Errorf("parse %q: %w", active, err)
		}
		if prior.Testing {
			if err := recoverTrialData(root, prior); err != nil {
				return err
			}
		}
		prior.Pending = []byte("null")
		next.Failed = prior.Failed
		if strings.EqualFold(prior.Active, id) {
			next.Generation = *prior.Generation
			if string(prior.Previous) != "null" {
				var previous string
				if err := json.Unmarshal(prior.Previous, &previous); err != nil {
					return err
				}
				next.Previous = &previous
			}
		} else {
			if *prior.Generation == 1<<53-1 {
				return fmt.Errorf("read %q: generation is exhausted", active)
			}
			next.Generation = *prior.Generation + 1
			next.Previous = &prior.Active
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	dest := filepath.Join(root, "versions", id)
	needsPublish := false
	if err := checkPath(dest, true); errors.Is(err, os.ErrNotExist) {
		needsPublish = true
	} else if err != nil {
		return err
	} else {
		existing, err := verifyRelease(dest, id, checkPath)
		if err != nil {
			if retainVersion(prior, id) {
				role := "previous"
				if strings.EqualFold(prior.Active, id) {
					role = "active"
				}
				return fmt.Errorf("verify installed release %q (%s; kept in place): %w", dest, role, err)
			}
			if err := quarantineRelease(dest); err != nil {
				return err
			}
			needsPublish = true
		} else if !maps.Equal(existing.Files, incoming.Files) {
			return fmt.Errorf("compare installed release %q to %q: different files for the same release ID", dest, stage)
		}
	}
	if needsPublish {
		if err := os.Rename(stage, dest); err != nil {
			return err
		}
		defer func() {
			if result != nil {
				if err := os.Rename(dest, stage); err != nil {
					result = errors.Join(result, fmt.Errorf("return unactivated release %q to staging: %w; rerun the installer after closing any program using the directory", dest, err))
				}
			}
		}()
	}
	return installHostImage(root, executable, move, func() error {
		if err := atomicInstallFile(active, strings.NewReader(string(data)+"\n")); err != nil {
			return fmt.Errorf("write activation record %q: %w", active, err)
		}
		if prior.TrialSnapshot {
			discardTrial(root)
		}
		return nil
	})
}

// Keep the rejected tree for inspection or cleanup with the versions directory.
func quarantineRelease(dest string) error {
	dir, err := os.MkdirTemp(filepath.Dir(dest), ".invalid-*")
	if err != nil {
		return fmt.Errorf("prepare quarantine for %q: %w", dest, err)
	}
	if err := os.Rename(dest, filepath.Join(dir, filepath.Base(dest))); err != nil {
		_ = os.Remove(dir)
		return fmt.Errorf("quarantine invalid release %q: %w", dest, err)
	}
	return nil
}

const hostImage = "HeyaHost.exe"
const hostSwapPrefix = ".heya-host-"

func installHostImage(root, executable string, move func(string, string, bool) error, commit func() error) error {
	image, err := os.ReadFile(executable)
	if err != nil {
		return err
	}
	target := filepath.Join(root, hostImage)
	priorErr := checkPath(target, false)
	if priorErr == nil {
		prior, err := os.ReadFile(target)
		if err != nil {
			return hostInstallError(target, err)
		}
		if sha256.Sum256(prior) == sha256.Sum256(image) {
			return commit()
		}
	} else if !errors.Is(priorErr, os.ErrNotExist) {
		return hostInstallError(target, priorErr)
	}

	staged, err := stageInstallFile(target, hostSwapPrefix, bytes.NewReader(image))
	if err != nil {
		return hostInstallError(target, err)
	}
	defer os.Remove(staged)

	// Move the mapped image away before publishing. Windows keeps the
	// running process on its original image and permits a same-volume rename.
	backup := staged + ".old"
	if priorErr == nil {
		if err := move(target, backup, false); err != nil {
			return hostInstallError(target, err)
		}
	}
	restore := func(cause error) error {
		if priorErr == nil {
			if err := move(backup, target, false); err != nil {
				return errors.Join(cause, fmt.Errorf("restore Host from %q: %w; keep the backup and rerun setup after the file lock clears", backup, err))
			}
		}
		return cause
	}
	if err := move(staged, target, false); err != nil {
		return hostInstallError(target, restore(err), staged)
	}
	if err := commit(); err != nil {
		if undoErr := move(target, staged, false); undoErr != nil {
			return errors.Join(err, hostInstallError(target, undoErr),
				fmt.Errorf("could not roll back Host; rerun setup after the file lock clears"))
		}
		return restore(err)
	}
	// A mapped backup may still be in use. The next Host launch retries cleanup.
	os.Remove(backup)
	return nil
}

func cleanOldHostImages(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	var matches []string
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, hostSwapPrefix) && strings.HasSuffix(name, ".old") {
			matches = append(matches, filepath.Join(root, name))
		}
	}
	if len(matches) == 0 {
		return
	}
	unlock, err := lockUpdate(root)
	if err != nil {
		return
	}
	defer unlock()
	if checkPath(filepath.Join(root, hostImage), false) != nil {
		return
	}
	for _, path := range matches {
		if checkPath(path, false) == nil {
			os.Remove(path)
		}
	}
}

func hostInstallError(target string, cause error, otherFiles ...string) error {
	paths := append([]string{target}, otherFiles...)
	holders, err := hostFileUsers(paths)
	if err != nil || holders == "" {
		holders = "possible holders from running Host images: " + runningHostImages(target)
		if err != nil {
			holders += fmt.Sprintf(" (file lock query failed: %v)", err)
		}
	}
	return fmt.Errorf("install Host image %q: %w; %s; let active work finish and close the listed program when safe, then rerun setup; if a background lock persists, restart Windows before trying again; if no process is listed, check file permissions or security software", target, cause, holders)
}

func tokenServiceArgs(verb, expectedSID string) ([]string, error) {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return nil, err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return nil, err
	}
	sid, err := user.User.Sid.String()
	if err != nil {
		return nil, err
	}
	const tokenElevationType = 18
	const tokenElevation = 20
	read := func(class uint32) (uint32, error) {
		var value, length uint32
		err := syscall.GetTokenInformation(token, class, (*byte)(unsafe.Pointer(&value)), 4, &length)
		return value, err
	}
	kind, err := read(tokenElevationType)
	if err != nil {
		return nil, err
	}
	elevated, err := read(tokenElevation)
	if err != nil {
		return nil, err
	}
	const tokenElevationTypeLimited = 3
	return serviceElevationArgs(verb, sid, expectedSID, kind == tokenElevationTypeLimited, elevated != 0)
}

// ShellExecuteEx runas starts a separate process with a system UAC prompt.
func runElevated(root string, args []string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := syscall.UTF16PtrFromString("runas")
	file, err := syscall.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	params, err := syscall.UTF16PtrFromString(strings.Join(args, " "))
	if err != nil {
		return err
	}
	cwd, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return err
	}
	type executeInfo struct {
		size, mask                        uint32
		window                            uintptr
		verb, file, parameters, directory *uint16
		show                              int32
		instance, idList, class, classKey uintptr
		hotKey                            uint32
		icon, process                     uintptr
	}
	const retainProcess = 0x40
	const noAsync = 0x100
	info := executeInfo{mask: retainProcess | noAsync, verb: verb, file: file, parameters: params, directory: cwd}
	info.size = uint32(unsafe.Sizeof(info))
	ok, _, err := shellExecuteEx.Call(uintptr(unsafe.Pointer(&info)))
	runtime.KeepAlive(info)
	if ok == 0 {
		return fmt.Errorf("ShellExecuteExW for %q: %w", exe, err)
	}
	if info.process == 0 {
		return fmt.Errorf("UAC did not return a process handle")
	}
	handle := syscall.Handle(info.process)
	defer syscall.CloseHandle(handle)
	result, err := syscall.WaitForSingleObject(handle, syscall.INFINITE)
	if err != nil || result != syscall.WAIT_OBJECT_0 {
		return fmt.Errorf("wait for elevated service command (result %d): %w", result, err)
	}
	var code uint32
	ok, _, err = getExitCodeProcess.Call(info.process, uintptr(unsafe.Pointer(&code)))
	if ok == 0 {
		return err
	}
	if code != 0 {
		return fmt.Errorf("elevated service command exited with code %d", code)
	}
	return nil
}

func serviceCommand(found installation, verb string) error {
	return runSetupHeya(found, "service", verb)
}

func runSetupHeya(found installation, args ...string) error {
	var buffer [32768]uint16
	length, _, err := syscall.NewLazyDLL("kernel32.dll").NewProc("GetSystemWindowsDirectoryW").
		Call(uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	if length == 0 || length >= uintptr(len(buffer)) {
		return fmt.Errorf("GetSystemWindowsDirectoryW: %w", err)
	}
	windows := syscall.UTF16ToString(buffer[:length])
	system := filepath.Join(windows, "System32")
	cmd := exec.Command(found.Node, append([]string{found.Bootstrap}, args...)...)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	cmd.Dir = filepath.Dir(found.HeyaHome)
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		name = strings.ToUpper(name)
		if strings.HasPrefix(name, "NODE_") || strings.HasPrefix(name, "HEYA_") {
			continue
		}
		switch name {
		case "PATH", "PSMODULEPATH", "SYSTEMROOT", "WINDIR", "COMSPEC":
			continue
		}
		cmd.Env = append(cmd.Env, entry)
	}
	// Resolve scheduled-task modules and executables from the Windows installation.
	cmd.Env = append(cmd.Env, "HEYA_HOME="+found.HeyaHome,
		"SystemRoot="+windows, "windir="+windows, "ComSpec="+filepath.Join(system, "cmd.exe"),
		"PATH="+system+";"+windows,
		"PSModulePath="+filepath.Join(system, "WindowsPowerShell", "v1.0", "Modules"))
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

func setupService(root, verb, expectedSID string) error {
	elevation, err := tokenServiceArgs(verb, expectedSID)
	if err != nil {
		return err
	}
	found, err := locate(root, checkPath)
	if err != nil {
		return err
	}
	if _, err := verifyRelease(found.Directory, found.Active, checkPath); err != nil {
		return err
	}
	if expectedSID != "" {
		return elevatedTask(root, found.HeyaHome, verb, expectedSID)
	}
	if verb == "install" && len(elevation) != 0 {
		if err := runElevated(root, elevation); err != nil {
			return err
		}
		return serviceCommand(found, verb)
	}
	if elevated, err := currentTokenElevated(); err != nil {
		return err
	} else if elevated {
		return fmt.Errorf("run the Heya installer from a normal Windows session")
	}
	err = serviceCommand(found, verb)
	if err != nil && verb == "uninstall" && len(elevation) != 0 {
		return runElevated(root, elevation)
	}
	if err != nil {
		return fmt.Errorf("service %s via %q: %w", verb, found.Bootstrap, err)
	}
	return nil
}

func removeInstallation(root string, deleteData bool) error {
	if err := checkPath(root, true); err != nil {
		return err
	}
	unlock, err := lockUpdate(root)
	if err != nil {
		return err
	}
	defer unlock()
	versions := filepath.Join(root, "versions")
	removed := filepath.Join(root, "versions.uninstalling")
	if err := checkPath(versions, true); err == nil {
		if err := setupService(root, "uninstall", ""); err != nil {
			return err
		}
		if err := os.Rename(versions, removed); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.RemoveAll(removed); err != nil {
		return err
	}
	if deleteData {
		if err := os.RemoveAll(filepath.Join(root, "heya")); err != nil {
			return err
		}
	}
	if err := os.Remove(filepath.Join(root, "active.json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
