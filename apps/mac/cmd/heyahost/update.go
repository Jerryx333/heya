package main

import (
	"archive/zip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/v2"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

const maxUpdateBytes = 512 << 20
const maxExpandedBytes = 1 << 30

type updateEnvelope struct {
	Manifest  []byte `json:"manifest"`
	Signature string `json:"signature"`
}

type updateManifest struct {
	Version  string `json:"version"`
	Channel  string `json:"channel"`
	Platform string `json:"platform"`
	Commit   string `json:"commit"`
	URL      string `json:"url"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
	MinHost  uint64 `json:"minHost"`
}

func (m updateManifest) release() release {
	return release{Version: m.Version, Channel: m.Channel, Platform: m.Platform, Commit: m.Commit}
}

var fullDigest = regexp.MustCompile(`^[a-f0-9]{64}$`)
var stableVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

func verifyUpdate(data []byte, key ed25519.PublicKey) (updateManifest, error) {
	var envelope updateEnvelope
	var m updateManifest
	if err := json.Unmarshal(data, &envelope, json.RejectUnknownMembers(true)); err != nil {
		return m, fmt.Errorf("invalid update envelope: %w", err)
	}
	signature, err := base64.StdEncoding.DecodeString(envelope.Signature)
	if err != nil || len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, envelope.Manifest, signature) {
		return m, fmt.Errorf("invalid Ed25519 update signature")
	}
	if err := json.Unmarshal(envelope.Manifest, &m, json.RejectUnknownMembers(true)); err != nil {
		return m, fmt.Errorf("invalid update manifest: %w", err)
	}
	if !m.release().valid() || !stableVersion.MatchString(m.Version) || m.URL == "" ||
		m.Size <= 0 || m.Size > maxUpdateBytes || !fullDigest.MatchString(m.SHA256) || m.MinHost == 0 {
		return m, fmt.Errorf("invalid update metadata")
	}
	return m, nil
}

func copyVerifiedUpdate(dst io.Writer, src io.Reader, m updateManifest) error {
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, hash), io.LimitReader(src, m.Size+1))
	if err != nil {
		return err
	}
	if n != m.Size || hex.EncodeToString(hash.Sum(nil)) != m.SHA256 {
		return fmt.Errorf("update size or SHA-256 mismatch")
	}
	return nil
}

// Stable friend versions use decimal components with no leading zeroes.
func compareStableVersions(a, b string) int {
	as, bs := strings.Split(a, "."), strings.Split(b, ".")
	for i := range as {
		if len(as[i]) != len(bs[i]) {
			return len(as[i]) - len(bs[i])
		}
		if order := strings.Compare(as[i], bs[i]); order != 0 {
			return order
		}
	}
	return 0
}

func extractUpdate(archive, destination string) error {
	zipFile, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer zipFile.Close()
	if len(zipFile.File) > 50_000 {
		return fmt.Errorf("too many update files")
	}
	seen := make(map[string]string)
	explicit := make(map[string]bool)
	var total uint64
	for _, entry := range zipFile.File {
		name := strings.TrimSuffix(entry.Name, "/")
		if name == "" || name == "." || path.Clean(name) != name || strings.HasPrefix(name, "/") {
			return fmt.Errorf("invalid update path %q", name)
		}
		var prefix string
		for _, component := range strings.Split(name, "/") {
			if !safeUpdateComponent(component) {
				return fmt.Errorf("invalid update path %q", name)
			}
			prefix = path.Join(prefix, component)
			folded := strings.ToLower(prefix)
			if prior := seen[folded]; prior != "" && prior != prefix {
				return fmt.Errorf("case alias in update path %q", name)
			}
			seen[folded] = prefix
		}
		if explicit[name] {
			return fmt.Errorf("duplicate update path %q", name)
		}
		explicit[name] = true
		target := filepath.Join(destination, filepath.FromSlash(name))
		if entry.Mode().IsDir() && entry.UncompressedSize64 == 0 {
			if err := os.MkdirAll(target, 0700); err != nil {
				return err
			}
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > maxExpandedBytes-total {
			return fmt.Errorf("unsupported update entry %q", name)
		}
		total += entry.UncompressedSize64
		if err := unpackUpdateFile(entry, target); err != nil {
			return err
		}
	}
	return nil
}

func safeUpdateComponent(component string) bool {
	return component != "" && strings.TrimRight(component, ". ") == component &&
		!strings.ContainsAny(component, `<>:"/\|?*~$`) && !deviceName.MatchString(component) &&
		!strings.ContainsAny(component, "⁰¹²³⁴⁵⁶⁷⁸⁹") &&
		strings.IndexFunc(component, func(r rune) bool { return r < 32 }) < 0
}

func unpackUpdateFile(entry *zip.File, target string) error {
	if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		return err
	}
	src, err := entry.Open()
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, copyErr := io.Copy(dst, io.LimitReader(src, int64(entry.UncompressedSize64)+1))
	closeErr := dst.Close()
	if copyErr != nil {
		return copyErr
	}
	if n != int64(entry.UncompressedSize64) {
		return fmt.Errorf("update entry size mismatch")
	}
	return closeErr
}

// Keep the installer and update publisher on the same engine shape.
var windowsUpdateEngineShape = "bytecode" // Test builds link the selected shape.

func requireChannelEngine(directory string) error {
	switch windowsUpdateEngineShape {
	case "bytecode":
		return requireEngineShape(directory, true)
	case "js":
		return requireEngineShape(directory, false)
	default:
		return fmt.Errorf("unknown Windows update engine shape")
	}
}

func requireEngineShape(directory string, bytecode bool) error {
	engine := filepath.Join(directory, "engine")
	data, err := readSmallFile(filepath.Join(engine, "engine.json"))
	if err != nil {
		return err
	}
	var manifest struct {
		Bytecode *bool
		Arch     string
	}
	if json.Unmarshal(data, &manifest, json.MatchCaseInsensitiveNames(true)) != nil ||
		manifest.Bytecode == nil || *manifest.Bytecode != bytecode || manifest.Arch != "win-x64" {
		return fmt.Errorf("Windows update engine shape differs from the channel")
	}
	dist := filepath.Join(engine, "heya", "dist")
	if bytecode {
		if err := localReleasePath(filepath.Join(dist, "load.cjs"), false); err != nil {
			return err
		}
	}
	extension := ".cjs"
	if bytecode {
		extension = ".jsc"
	}
	for _, name := range []string{"cli", "agent-hook-cli", "agent-remote-relay", "outer-cli", "compile-cache"} {
		if err := localReleasePath(filepath.Join(dist, name+extension), false); err != nil {
			return err
		}
	}
	return filepath.WalkDir(dist, func(name string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && entry.Name() != ".bundle" || (bytecode && entry.Name() == "load.cjs") || filepath.Ext(name) == extension {
			return nil
		}
		return fmt.Errorf("unexpected file in Windows engine: %q", entry.Name())
	})
}
