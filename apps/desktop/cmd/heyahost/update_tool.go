//go:build ignore

// Run via publish-dist-windows.sh. The Windows signing key path is read from the environment.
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
	"path/filepath"
	"strings"
)

func packUpdate(directory, output, base string) error {
	manifest, err := os.ReadFile(filepath.Join(directory, releaseManifest))
	var r release
	if err != nil {
		return err
	}
	if err := json.Unmarshal(manifest, &r); err != nil || !r.valid() || !stableVersion.MatchString(r.Version) {
		return fmt.Errorf("invalid stable friend release")
	}
	if _, err := verifyRelease(directory, r.id(), localReleasePath); err != nil {
		return err
	}
	if err := requireChannelEngine(directory); err != nil {
		return err
	}
	keyData, err := readSmallFile(os.Getenv("HEYA_WINDOWS_UPDATE_KEY"))
	if err != nil {
		return fmt.Errorf("read Windows update signing key: %w", err)
	}
	rawKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(keyData)))
	if err != nil || len(rawKey) != ed25519.PrivateKeySize {
		return fmt.Errorf("invalid Windows update signing key")
	}
	key := ed25519.NewKeyFromSeed(rawKey[:ed25519.SeedSize])
	expected, err := readSmallFile(os.Getenv("HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE"))
	if err != nil || base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != strings.TrimSpace(string(expected)) {
		return fmt.Errorf("Windows signing key does not match the Host public key")
	}
	name := "heya-" + r.id() + "-win-x64.zip"
	archive, err := os.OpenFile(filepath.Join(output, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	hash := sha256.New()
	writer := zip.NewWriter(io.MultiWriter(archive, hash))
	err = writer.AddFS(os.DirFS(directory))
	zipErr := writer.Close()
	info, statErr := archive.Stat()
	closeErr := archive.Close()
	if err != nil || zipErr != nil || statErr != nil || closeErr != nil {
		return fmt.Errorf("write Windows update archive: %v %v %v %v", err, zipErr, statErr, closeErr)
	}
	if info.Size() > maxUpdateBytes {
		return fmt.Errorf("Windows update archive too large")
	}
	m := updateManifest{Version: r.Version, Channel: r.Channel, Platform: r.Platform, Commit: r.Commit,
		URL: base + "/" + name, Size: info.Size(), SHA256: hex.EncodeToString(hash.Sum(nil)), MinHost: 1}
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	envelope, err := json.Marshal(updateEnvelope{Manifest: data, Signature: base64.StdEncoding.EncodeToString(ed25519.Sign(key, data))})
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(output, "update-windows-amd64.json"), envelope, 0644); err != nil {
		return err
	}
	fmt.Println(name)
	return nil
}

func main() {
	if len(os.Args) != 4 {
		fmt.Fprintln(os.Stderr, "用法 update-tool <版本目录> <空输出目录> <Windows feed 地址>") // l10n:content 发布工具用法
		os.Exit(2)
	}
	if err := packUpdate(os.Args[1], os.Args[2], os.Args[3]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
