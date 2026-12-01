package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func removeInstallation(path string, deleteData bool) error {
	return removeInstallationWithService(path, deleteData, nil)
}

func removeInstallationWithService(path string, deleteData bool, service func(string, string, string, bool) error) error {
	if err := checkPath(filepath.Dir(path), true); err != nil {
		return err
	}
	// Pin the installation directory without following it or sharing delete access.
	guard, err := guardInstallRoot(path)
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(guard)
	root, err := os.OpenRoot(path)
	if err != nil {
		return err
	}
	defer root.Close()

	checkDesktop := func() error {
		pid, err := installedDesktopPID(path)
		if err == nil && pid != 0 {
			return fmt.Errorf("%w (PID %d)", errDesktopRunning, pid)
		}
		return err
	}
	if err := uninstallStep("check for running desktop", checkDesktop); err != nil {
		return err
	}

	// Serialize with activation and desktop launch. Delete these lock files
	// only after closing their exclusive handles.
	var unlocks []func()
	unlock := func() {
		for _, release := range unlocks {
			release()
		}
		unlocks = nil
	}
	defer unlock()
	acquire := func(name string) error {
		return uninstallStep("acquire "+name, func() error {
			release, err := lockHostFile(path, name)
			if err != nil {
				return fmt.Errorf("%q: %w", filepath.Join(path, name), err)
			}
			unlocks = append(unlocks, release)
			return nil
		})
	}
	if err := acquire("desktop.lock"); err != nil {
		return err
	}
	// A launcher may have started between the first check and the lock.
	if err := uninstallStep("recheck for running desktop", checkDesktop); err != nil {
		return err
	}

	versions, retired := "versions", "versions.uninstalling"
	release, locateErr := locate(path, checkPath)
	// The engine's uninstall command canonicalizes HEYA_HOME. Use the task-only
	// path if the engine is unavailable or HEYA_HOME cannot safely be opened.
	safeHome := checkPath(filepath.Join(path, "heya"), true)
	canRestore := locateErr == nil && (safeHome == nil || errors.Is(safeHome, os.ErrNotExist))
	if canRestore {
		_, verifyErr := verifyRelease(release.Directory, release.Active, checkPath)
		canRestore = verifyErr == nil
	}
	if service == nil {
		service = setupService
	} else {
		// The test service substitutes for the installed engine and scheduled task.
		canRestore = true
	}
	unregister := func() error {
		fmt.Fprintln(os.Stderr, "未能停独立 hc：引擎或数据目录不可用，仅注销自启任务") // l10n:content 卸载诊断日志
		return unregisterTaskWithoutEngine(path)
	}
	if canRestore {
		unregister = func() error { return service(path, "uninstall", "", true) }
	}
	renamed := false
	dataRenamed := make(map[string]bool)
	rename := func(from, to string) error {
		return uninstallStep(fmt.Sprintf("rename %q to %q", filepath.Join(path, from), filepath.Join(path, to)), func() error {
			return renameUninstallItem(root, from, to)
		})
	}
	restore := func() error {
		if !canRestore {
			return nil
		}
		unlock()
		return uninstallStep("restore startup task", func() error {
			return service(path, "install", "", false)
		})
	}
	rollback := func(cause error) error {
		return restoreUninstall(cause, renamed, dataRenamed, rename, restore)
	}
	if err := uninstallStep("unregister startup task", unregister); err != nil {
		return rollback(err)
	}
	if err := uninstallStep("stop remaining installation processes", func() error {
		return stopUninstallProcesses(path)
	}); err != nil {
		return rollback(err)
	}
	// A closing supervisor can still hold the update lock until it exits.
	if err := acquire("update.lock"); err != nil {
		return rollback(uninstallFileError(path, err))
	}
	remove := func(name string) error {
		if err := removeInstallItem(root, name); err != nil {
			return uninstallFileError(path, err)
		}
		return nil
	}
	if deleteData {
		stat := func(name string) (os.FileInfo, error) {
			info, err := root.Lstat(name)
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				return nil, uninstallFileError(path, err)
			}
			return info, err
		}
		if err := retireUninstallData(stat, remove, rename, func(err error) error {
			return uninstallDataRenameError(path, err)
		}, dataRenamed); err != nil {
			return rollback(err)
		}
	} else {
		for _, data := range uninstallData {
			if _, err := root.Lstat(data.retired); err == nil {
				fmt.Fprintf(os.Stderr, "keep-data: leaving previously retired data at %q\n", filepath.Join(path, data.retired))
			} else if !errors.Is(err, os.ErrNotExist) {
				fmt.Fprintf(os.Stderr, "keep-data: unable to check for previously retired data: %v\n", err)
			}
		}
	}
	// A previous attempt may have stopped after moving the version tree.
	if err := remove(retired); err != nil {
		return rollback(err)
	}
	attrs, err := uninstallAttributes(filepath.Join(path, versions))
	switch {
	case err == nil && attrs&syscall.FILE_ATTRIBUTE_DIRECTORY != 0 && attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT == 0:
		if err := rename(versions, retired); err != nil {
			return rollback(uninstallFileError(path, err))
		}
		renamed = true
	case err == nil:
		if err := remove(versions); err != nil {
			return rollback(err)
		}
	case !errors.Is(err, os.ErrNotExist):
		return rollback(err)
	}
	if renamed {
		if err := remove(retired); err != nil {
			return rollback(err)
		}
	}
	// The version tree is gone. Leave retired data in place on failure so
	// a retry can continue without restoring a partly deleted installation.
	names, err := cleanupNames(root, deleteData)
	if err != nil {
		return err
	}
	for _, name := range names {
		if err := remove(name); err != nil {
			return err
		}
	}
	if err := remove("active.json"); err != nil {
		return err
	}
	if deleteData {
		unlock()
		for _, name := range uninstallLocks {
			if err := remove(name); err != nil {
				return err
			}
		}
		// Leave any partially deleted HEYA_HOME under its retired name so
		// the next attempt can finish cleaning it up.
		for _, data := range uninstallData {
			if err := remove(data.retired); err != nil {
				return err
			}
		}
	}
	return nil
}

func restoreUninstall(cause error, versionsRenamed bool, dataRenamed map[string]bool, rename func(string, string) error, restoreStartup func() error) error {
	if versionsRenamed {
		cause = errors.Join(cause, rename("versions.uninstalling", "versions"))
	}
	for _, data := range uninstallData {
		if dataRenamed[data.live] {
			cause = errors.Join(cause, rename(data.retired, data.live))
		}
	}
	return errors.Join(cause, restoreStartup())
}

func uninstallAttributes(path string) (uint32, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	attrs, err := syscall.GetFileAttributes(name)
	if err != nil {
		return 0, &os.PathError{Op: "GetFileAttributes", Path: path, Err: err}
	}
	return attrs, nil
}

func renameUninstallItem(root *os.Root, from, to string) error {
	err := root.Rename(from, to)
	for _, delay := range []time.Duration{100, 250, 500, 1000} {
		if !uninstallSharingError(err) {
			break
		}
		time.Sleep(delay * time.Millisecond)
		err = root.Rename(from, to)
	}
	return err
}

const fileReadAttributes = 0x80

func openUninstallLog() (*os.File, error) {
	temp := os.TempDir()
	path := filepath.Join(temp, "Heya-uninstall.log")
	if err := checkPath(temp, true); err != nil {
		return nil, err
	}
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.FILE_APPEND_DATA|fileReadAttributes,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_ALWAYS,
		syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	var info syscall.ByHandleFileInformation
	err = syscall.GetFileInformationByHandle(handle, &info)
	if err == nil && (info.FileAttributes&(syscall.FILE_ATTRIBUTE_REPARSE_POINT|syscall.FILE_ATTRIBUTE_DIRECTORY) != 0 || info.NumberOfLinks != 1) {
		err = fmt.Errorf("invalid uninstall log file")
	}
	if err != nil {
		syscall.CloseHandle(handle)
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(handle), path), nil
}

func guardInstallRoot(path string) (syscall.Handle, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	handle, err := syscall.CreateFile(name, fileReadAttributes,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_EXISTING,
		syscall.FILE_FLAG_OPEN_REPARSE_POINT|syscall.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return 0, &os.PathError{Op: "open", Path: path, Err: err}
	}
	var info syscall.ByHandleFileInformation
	err = syscall.GetFileInformationByHandle(handle, &info)
	if err == nil && info.FileAttributes&(syscall.FILE_ATTRIBUTE_DIRECTORY|syscall.FILE_ATTRIBUTE_REPARSE_POINT) != syscall.FILE_ATTRIBUTE_DIRECTORY {
		err = fmt.Errorf("expected an installation directory without reparse points")
	}
	if err != nil {
		syscall.CloseHandle(handle)
		return 0, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return handle, nil
}

func unregisterTaskWithoutEngine(root string) error {
	elevation, err := tokenServiceArgs("uninstall", "")
	if err != nil {
		return err
	}
	sid, err := processUserSID(syscall.Handle(^uintptr(0)))
	if err != nil {
		return err
	}
	err = elevatedTask(root, filepath.Join(root, "heya"), "uninstall", sid)
	if err != nil && len(elevation) != 0 {
		return runElevated(root, []string{"uninstall-service", sid, "--installer-log=uninstall"})
	}
	return err
}
