package appstate

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// Privacy is what macOS grants one of heya's long-running processes, as that
// process last recorded it in ~/.heya/privacy (heya's src/setup/privacy.ts):
// task sessions run under herdr-core, the daemon under node. An app cannot read
// another's permissions, so Heya only shows the records. Status is granted,
// denied or unknown.
type Privacy struct {
	Responsible string            `json:"responsible"`
	CheckedAt   int64             `json:"checkedAt"`
	Permissions map[string]string `json:"permissions"`
}

// privacyPlaces is where the heya daemons on this Mac keep their records, and
// whether one is set up here at all. The owner's main Mac runs
// ai.heya.daemon on ~/.heya; a second Mac runs ai.heya.peer-daemon on its own
// HEYA_HOME (~/.heya-peer), and reading only ~/.heya showed it
// 「还没读到」 while it did run tasks, with permissions missing. So the homes
// come from the LaunchAgents that start a daemon. Without one, ~/.heya is still
// read (a daemon started by hand), and the page says no tasks run here when
// that has no records either.
func privacyPlaces(deps Deps) (dirs []string, daemon bool) {
	fallback := deps.PrivacyDir
	if fallback == "" {
		home := os.Getenv("HEYA_HOME")
		if home != "" {
			return []string{filepath.Join(home, "privacy")}, true
		}
		if user, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(user, ".heya")
		}
		fallback = filepath.Join(home, "privacy")
	} else if deps.LaunchAgents == "" {
		return []string{fallback}, true
	}
	agents := deps.LaunchAgents
	if agents == "" {
		user, err := os.UserHomeDir()
		if err != nil {
			return []string{fallback}, false
		}
		agents = filepath.Join(user, "Library", "LaunchAgents")
	}
	for _, name := range []string{"ai.heya.daemon.plist", "ai.heya.peer-daemon.plist"} {
		data, err := os.ReadFile(filepath.Join(agents, name))
		if err != nil {
			continue
		}
		dir := fallback
		if home := plistHeyaHome(data); filepath.IsAbs(home) {
			dir = filepath.Join(home, "privacy")
		}
		if !slices.Contains(dirs, dir) {
			dirs = append(dirs, dir)
		}
	}
	if len(dirs) == 0 {
		return []string{fallback}, false
	}
	return dirs, true
}

// plistHeyaHome reads EnvironmentVariables' HEYA_HOME out of a LaunchAgent's
// XML plist (what heya writes): the string after that key, in that dict only.
// "" when it sets none.
func plistHeyaHome(data []byte) string {
	d := xml.NewDecoder(bytes.NewReader(data))
	var text strings.Builder
	last := ""         // the key just read
	depth, env := 0, 0 // env is the depth of EnvironmentVariables' dict, 0 outside it
	for {
		token, err := d.Token()
		if err != nil {
			return ""
		}
		switch t := token.(type) {
		case xml.StartElement:
			depth++
			text.Reset()
			if t.Name.Local == "dict" && env == 0 && last == "EnvironmentVariables" {
				env = depth
			}
			if t.Name.Local != "key" && t.Name.Local != "string" {
				last = ""
			}
		case xml.CharData:
			text.Write(t)
		case xml.EndElement:
			switch t.Name.Local {
			case "key":
				last = text.String()
			case "string":
				if env > 0 && depth == env+1 && last == "HEYA_HOME" {
					return text.String()
				}
				last = ""
			case "dict":
				if depth == env {
					env = 0
				}
			}
			depth--
		}
	}
}

// readPrivacyPlaces reads every place; a process recorded in two keeps its
// newest record.
func readPrivacyPlaces(dirs []string) []Privacy {
	var records []Privacy
	for _, dir := range dirs {
		for _, record := range readPrivacy(dir) {
			i := slices.IndexFunc(records, func(r Privacy) bool { return r.Responsible == record.Responsible })
			switch {
			case i < 0:
				records = append(records, record)
			case record.CheckedAt > records[i].CheckedAt:
				records[i] = record
			}
		}
	}
	sort.Slice(records, func(i, j int) bool { return records[i].Responsible < records[j].Responsible })
	return records
}

func readPrivacy(dir string) []Privacy {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var records []Privacy
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		var record Privacy
		if err != nil || json.Unmarshal(data, &record) != nil || record.Responsible == "" || record.Permissions == nil {
			continue
		}
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool { return records[i].Responsible < records[j].Responsible })
	return records
}

// RefreshPrivacy reads the records again.
func (s *State) RefreshPrivacy() {
	dirs, daemon := privacyPlaces(s.deps)
	records := readPrivacyPlaces(dirs)
	s.mu.Lock()
	s.privacy, s.privacyNoDaemon = records, !daemon
	s.mu.Unlock()
	s.changed()
}

// CheckPrivacy asks each heya daemon here to check its permissions once more (it watches
// for this file, heya's PRIVACY_REQUEST) and reads the records as the answer comes:
// at once, then twice more over the next few seconds. Only when Permissions opens
//; nothing runs on a timer.
func (s *State) CheckPrivacy(ctx context.Context) {
	// A Mac without a daemon gets no ~/.heya made for it; a directory already
	// there is a daemon's (one started by hand), and it is asked too.
	dirs, daemon := privacyPlaces(s.deps)
	for _, dir := range dirs {
		if daemon {
			_ = os.MkdirAll(dir, 0o700)
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			_ = os.WriteFile(filepath.Join(dir, ".refresh"), []byte(time.Now().Format(time.RFC3339Nano)), 0o600)
		}
	}
	s.RefreshPrivacy()
	for _, wait := range []time.Duration{1500 * time.Millisecond, 2 * time.Second} {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		s.RefreshPrivacy()
	}
}
