package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Files attached in a session's box (docs/design.md「会话里发图」): the
// terminal took only text, so each file was copied here and its path went
// with the message, one "附件：<path>" line each. Heya no longer sends to
// sessions; the lines in old conversations still show as files. The copies are pruned where they are made — on every new copy and
// when the App starts — never by a timer of their own.
const (
	sessionFileMax    = 50 << 20  // one file
	sessionFilesTotal = 200 << 20 // all of them, oldest go first
	sessionFilesKeep  = 7 * 24 * time.Hour
	attachedPrefix    = "附件：" // l10n:content 发给终端并从历史解析的附件协议前缀
)

type errSessionFileTooLargeError struct{}

func (errSessionFileTooLargeError) Error() string { return locales.SessionFilesTooLarge() }

var errSessionFileTooLarge error = errSessionFileTooLargeError{}

func defaultSessionFilesDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	name := "heya-session-files"
	if flavor.Preview() {
		name = "heya-preview-session-files"
	}
	return filepath.Join(home, ".local", "state", name)
}

// saveSessionFile copies data into the cache as <day>/<random>-<name> and
// returns its path.
func saveSessionFile(root, name string, data io.Reader, now time.Time) (string, error) {
	if root == "" {
		return "", errors.New(locales.SessionFilesNoDirectory())
	}
	day := filepath.Join(root, now.Format("20060102"))
	if err := os.MkdirAll(day, 0o700); err != nil {
		return "", err
	}
	var random [6]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	path := filepath.Join(day, hex.EncodeToString(random[:])+"-"+cleanFileName(name))
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	written, err := io.Copy(file, io.LimitReader(data, sessionFileMax+1))
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil && written > sessionFileMax {
		err = errSessionFileTooLarge
	}
	if err != nil {
		_ = os.Remove(path)
		return "", err
	}
	pruneSessionFiles(root, now)
	return path, nil
}

// cleanFileName keeps a name readable in the message and safe on one line.
func cleanFileName(name string) string {
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
			return '_'
		}
		return r
	}, filepath.Base(name))
	if runes := []rune(name); len(runes) > 80 {
		name = string(runes[len(runes)-80:])
	}
	if name == "" || name == "." || name == ".." {
		name = "file"
	}
	return name
}

// pruneSessionFiles removes copies older than a week, then the oldest ones
// while all of them take more than sessionFilesTotal, then emptied days.
func pruneSessionFiles(root string, now time.Time) {
	if root == "" {
		return
	}
	type copy struct {
		path string
		size int64
		at   time.Time
	}
	var kept []copy
	var total int64
	days, _ := os.ReadDir(root)
	for _, day := range days {
		if !day.IsDir() {
			continue
		}
		dir := filepath.Join(root, day.Name())
		files, _ := os.ReadDir(dir)
		for _, file := range files {
			info, err := file.Info()
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			path := filepath.Join(dir, file.Name())
			if now.Sub(info.ModTime()) > sessionFilesKeep {
				_ = os.Remove(path)
				continue
			}
			kept = append(kept, copy{path, info.Size(), info.ModTime()})
			total += info.Size()
		}
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].at.Before(kept[j].at) })
	for _, c := range kept {
		if total <= sessionFilesTotal {
			break
		}
		if os.Remove(c.path) == nil {
			total -= c.size
		}
	}
	for _, day := range days {
		if day.IsDir() {
			_ = os.Remove(filepath.Join(root, day.Name())) // only when empty
		}
	}
}

// removeSessionFile deletes a copy taken off the box before it was sent.
func removeSessionFile(root, path string) {
	if root != "" && underRoot(root, path) {
		_ = os.Remove(path)
	}
}

func underRoot(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && filepath.IsAbs(path) && !strings.HasPrefix(rel, "..") && rel != "."
}

// splitAttached takes a message's attachment lines back out, the ones
// naming a copy in the cache, for the conversation to show as files.
func splitAttached(root, text string) (string, []string) {
	if root == "" || !strings.Contains(text, attachedPrefix) {
		return text, nil
	}
	var body, paths []string
	for _, line := range strings.Split(text, "\n") {
		if path, ok := strings.CutPrefix(strings.TrimSpace(line), attachedPrefix); ok && underRoot(root, path) {
			paths = append(paths, path)
			continue
		}
		body = append(body, line)
	}
	return strings.TrimSpace(strings.Join(body, "\n")), paths
}
