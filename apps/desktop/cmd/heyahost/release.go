package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const releaseManifest = "release.json"

var releaseVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$`)
var commitHash = regexp.MustCompile(`^[a-f0-9]{40}$`)

type release struct {
	Version  string            `json:"version"`
	Channel  string            `json:"channel"`
	Platform string            `json:"platform"`
	Commit   string            `json:"commit"`
	Files    map[string]string `json:"files"`
}

func (r release) id() string {
	return "v" + r.Version + "-" + r.Commit
}

func (r release) valid() bool {
	return releaseVersion.MatchString(r.Version) && r.Channel == "friend" &&
		r.Platform == "win-x64" && commitHash.MatchString(r.Commit) && validVersion(r.id())
}

func hashReleaseFiles(dir string, check func(string, bool) error) (map[string]string, error) {
	files := make(map[string]string)
	seen := make(map[string]bool)
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := check(path, entry.IsDir()); err != nil {
			return err
		}
		if path == dir {
			return nil
		}
		name, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		if strings.ContainsAny(entry.Name(), `<>:"/\|?*$`) ||
			strings.TrimRight(entry.Name(), ". ") != entry.Name() || deviceName.MatchString(entry.Name()) {
			return fmt.Errorf("invalid Windows release path %q", name)
		}
		name = filepath.ToSlash(name)
		folded := strings.ToLower(name)
		if seen[folded] {
			return fmt.Errorf("duplicate Windows release path %q", name)
		}
		seen[folded] = true
		if entry.IsDir() || name == releaseManifest {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		hash := sha256.New()
		_, err = io.Copy(hash, f)
		f.Close()
		if err != nil {
			return err
		}
		files[name] = hex.EncodeToString(hash.Sum(nil))
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, path := range []string{"Heya.exe", "engine/node.exe", "engine/heya/bin/heya-bootstrap.mjs"} {
		if files[path] == "" {
			return nil, fmt.Errorf("missing release file %q", path)
		}
	}
	return files, nil
}

func verifyRelease(dir, id string, check func(string, bool) error) (release, error) {
	var r release
	path := filepath.Join(dir, releaseManifest)
	if err := check(path, false); err != nil {
		return r, err
	}
	f, err := os.Open(path)
	if err != nil {
		return r, err
	}
	defer f.Close()
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return r, err
	}
	if len(data) > limit || json.Unmarshal(data, &r, json.RejectUnknownMembers(true)) != nil || !r.valid() || r.id() != id {
		return r, fmt.Errorf("invalid release.json for %q", id)
	}
	actual, err := hashReleaseFiles(dir, check)
	if err != nil {
		return r, err
	}
	if len(r.Files) != len(actual) {
		return r, fmt.Errorf("release file count differs from release.json")
	}
	for path, hash := range actual {
		if r.Files[path] != hash {
			return r, fmt.Errorf("release SHA-256 mismatch for %q", path)
		}
	}
	return r, nil
}

func writeRelease(dir, version, commit string, check func(string, bool) error) (release, error) {
	r := release{Version: version, Channel: "friend", Platform: "win-x64", Commit: commit}
	if !r.valid() {
		return r, fmt.Errorf("invalid release version or commit")
	}
	var err error
	r.Files, err = hashReleaseFiles(dir, check)
	if err != nil {
		return r, err
	}
	data, err := json.Marshal(r, json.Deterministic(true), jsontext.WithIndent("  "))
	if err != nil {
		return r, err
	}
	return verifyWrittenRelease(dir, r.id(), data, check)
}

func verifyWrittenRelease(dir, id string, data []byte, check func(string, bool) error) (release, error) {
	path := filepath.Join(dir, releaseManifest)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return release{}, err
	}
	_, writeErr := f.Write(append(data, '\n'))
	closeErr := f.Close()
	if writeErr != nil {
		return release{}, writeErr
	}
	if closeErr != nil {
		return release{}, closeErr
	}
	return verifyRelease(dir, id, check)
}

func localReleasePath(path string, directory bool) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if directory && info.IsDir() || !directory && info.Mode().IsRegular() {
		return nil
	}
	return fmt.Errorf("invalid release file type %q", path)
}
