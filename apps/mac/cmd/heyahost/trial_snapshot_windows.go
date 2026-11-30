package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const trialSnapshot = ".trial-snapshot"

var trialFiles = []string{
	"config.json",
	"heya.db", "heya.db-wal", "heya.db-shm", "heya.db-journal",
	"state.db", "state.db-wal", "state.db-shm", "state.db-journal",
	"agent-api.db", "agent-api.db-wal", "agent-api.db-shm", "agent-api.db-journal",
	"heya-archive.db", "heya-archive.db-wal", "heya-archive.db-shm", "heya-archive.db-journal",
}

func waitTrialWriters(root string) error {
	versions := filepath.Join(root, "versions")
	deadline := time.Now().Add(15 * time.Second)
	for {
		running, err := versionProcesses(versions, root)
		if err != nil || !running {
			return err
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("versioned Node processes are still running after 15s")
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func saveTrial(root string) error {
	if err := waitTrialWriters(root); err != nil {
		return err
	}
	home := filepath.Join(root, "heya")
	if err := checkPath(home, true); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(home, ".trial-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	for _, name := range trialFiles {
		err := copyTrialFile(filepath.Join(home, name), filepath.Join(stage, name))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	dest := filepath.Join(home, trialSnapshot)
	if err := os.RemoveAll(dest); err != nil {
		return err
	}
	return os.Rename(stage, dest)
}

func copyTrialFile(src, dest string) error {
	if err := checkPath(src, false); err != nil {
		return err
	}
	file, err := os.Open(src)
	if err != nil {
		return err
	}
	defer file.Close()
	return atomicInstallFile(dest, file)
}

func restoreTrial(root string) error {
	if err := waitTrialWriters(root); err != nil {
		return err
	}
	home := filepath.Join(root, "heya")
	snapshot := filepath.Join(home, trialSnapshot)
	if err := checkPath(snapshot, true); err != nil {
		return fmt.Errorf("trial snapshot unavailable: %w", err)
	}
	for _, name := range trialFiles {
		dest := filepath.Join(home, name)
		err := copyTrialFile(filepath.Join(snapshot, name), dest)
		if errors.Is(err, os.ErrNotExist) {
			err = os.Remove(dest)
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func discardTrial(root string) {
	if err := os.RemoveAll(filepath.Join(root, "heya", trialSnapshot)); err != nil {
		updateLog(root, err.Error())
	}
}

func recoverTrialData(root string, state activation) error {
	if state.TrialSnapshot {
		return restoreTrial(root)
	}
	// Hosts from before snapshot support may leave a testing marker alone.
	updateLog(root, "interrupted legacy activation has no trial snapshot")
	return waitTrialWriters(root)
}
