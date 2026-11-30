package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const updateHostProtocol = 1

var windowsUpdatePublicKey string // Windows-only build linker value.
var windowsUpdateBase = ""

func updateRequest(ctx context.Context, client *http.Client, address string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("update request returned HTTP %d", resp.StatusCode)
	}
	return resp.Body, nil
}

func updateInstalled(root string) error {
	key, err := base64.StdEncoding.DecodeString(windowsUpdatePublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return fmt.Errorf("Windows update public key is missing or invalid")
	}
	return stageUpdate(root, key)
}

func stageUpdate(root string, key ed25519.PublicKey) error {
	if err := checkPath(root, true); err != nil {
		return err
	}
	unlock, err := lockHostFile(root, "update-fetch.lock")
	if err != nil {
		return err
	}
	defer unlock()
	found, err := locate(root, checkPath)
	if err != nil {
		return err
	}
	if pendingID(found.Activation) != "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	base := strings.TrimRight(windowsUpdateBase, "/")
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" || parsed.RawQuery != "" {
		return fmt.Errorf("invalid Windows update base URL")
	}
	body, err := updateRequest(ctx, client, base+"/update-windows-amd64.json")
	if err != nil {
		return err
	}
	const manifestLimit = 16 * 1024
	data, err := io.ReadAll(io.LimitReader(body, manifestLimit+1))
	body.Close()
	if err != nil || len(data) > manifestLimit {
		return fmt.Errorf("could not read bounded Windows update manifest")
	}
	m, err := verifyUpdate(data, key)
	if err != nil {
		return err
	}
	id := m.release().id()
	if m.URL != base+"/heya-"+id+"-win-x64.zip" || m.MinHost > updateHostProtocol {
		return fmt.Errorf("update URL or minimum Host protocol mismatch")
	}
	current, err := verifyRelease(found.Directory, found.Active, checkPath)
	if err != nil {
		return err
	}
	// A failed release is still a version we accepted from the feed. Retrying
	// uses a newer version number, even if the old active stayed in service.
	if !stableVersion.MatchString(current.Version) {
		return fmt.Errorf("current friend version is not stable")
	}
	highest := current.Version
	for _, failed := range found.Failed {
		if len(failed) <= 42 || !strings.HasPrefix(failed, "v") {
			continue
		}
		version := failed[1 : len(failed)-41]
		if stableVersion.MatchString(version) && compareStableVersions(version, highest) > 0 {
			highest = version
		}
	}
	if slices.Contains(found.Failed, id) || compareStableVersions(m.Version, highest) <= 0 {
		return nil
	}
	install, cleanup, err := downloadVersion(ctx, client, root, m)
	if err != nil {
		return err
	}
	defer cleanup()
	publishUnlock, err := waitUpdateLock(root)
	if err != nil {
		return err
	}
	defer publishUnlock()
	latest, err := locate(root, checkPath)
	if err != nil {
		return err
	}
	if latest.Active != found.Active || *latest.Generation != *found.Generation ||
		pendingID(latest.Activation) != "" || !slices.Equal(found.Failed, latest.Failed) {
		return nil
	}
	if err := install(); err != nil {
		return err
	}
	latest.Pending, _ = json.Marshal(id)
	if err := storeActivation(root, latest.Activation); err != nil {
		return err
	}
	return nil
}

func downloadVersion(ctx context.Context, client *http.Client, root string, m updateManifest) (install func() error, cleanup func(), result error) {
	updates := filepath.Join(root, "updates")
	if err := os.Mkdir(updates, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, nil, err
	}
	if err := checkPath(updates, true); err != nil {
		return nil, nil, err
	}
	archive, err := os.CreateTemp(updates, ".download-*.zip")
	if err != nil {
		return nil, nil, err
	}
	defer os.Remove(archive.Name())
	body, err := updateRequest(ctx, client, m.URL)
	if err != nil {
		archive.Close()
		return nil, nil, err
	}
	err = copyVerifiedUpdate(archive, body, m)
	body.Close()
	closeErr := archive.Close()
	if err != nil || closeErr != nil {
		return nil, nil, errors.Join(err, closeErr)
	}
	stage, err := os.MkdirTemp(filepath.Join(root, "versions"), ".update-*.tmp")
	if err != nil {
		return nil, nil, err
	}
	cleanup = func() { os.RemoveAll(stage) }
	defer func() {
		if result != nil {
			os.RemoveAll(stage)
		}
	}()
	if err := extractUpdate(archive.Name(), stage); err != nil {
		return nil, nil, err
	}
	id := m.release().id()
	if _, err := verifyRelease(stage, id, checkPath); err != nil {
		return nil, nil, err
	}
	if err := requireChannelEngine(stage); err != nil {
		return nil, nil, err
	}
	return func() error {
		dest := filepath.Join(root, "versions", id)
		if _, err := os.Lstat(dest); errors.Is(err, os.ErrNotExist) {
			return os.Rename(stage, dest)
		} else if err != nil {
			return err
		}
		// An interruption between publishing the directory and setting pending may be retried.
		existing, err := verifyRelease(dest, id, checkPath)
		if err != nil {
			return err
		}
		incoming, err := verifyRelease(stage, id, checkPath)
		if err != nil {
			return err
		}
		if !maps.Equal(existing.Files, incoming.Files) {
			return fmt.Errorf("update directory already exists with different files")
		}
		return nil
	}, cleanup, nil
}

func watchUpdates(root string, stop <-chan struct{}) {
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-stop:
			return
		case <-timer.C:
			if err := updateInstalled(root); err != nil {
				updateLog(root, fmt.Sprintf("scheduled update check: %v", err))
			}
			timer.Reset(24 * time.Hour)
		}
	}
}
