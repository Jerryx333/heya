package report

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// AILogLines is how many of heya.log's last lines feedback the AI drafted
// carries: enough to see what Heya did around the trouble, few enough that
// the friend reads them all on the card.
const AILogLines = 40

// AIFeedback is the report of feedback heya's AI drafted on Heya for friends
// (decided): heya's words, already scrubbed there and scrubbed
// again here, with which Heya, system and Mac, and the last AILogLines of
// heya.log, cleaned as feedback's diagnostics are (cleanLogLine). The card
// shows all of it; Send sends it as it is, nothing added.
func AIFeedback(logDir, app, text string) Report {
	home, _ := os.UserHomeDir()
	r := Report{Kind: "feedback", App: app, Message: clip(Scrub(strings.TrimSpace(text), home), MaxMessage)}
	r.OS, r.Model = System()
	r.Log = lastLines(LogTail(logDir, home), AILogLines)
	return r
}

// lastLines is the last n lines of text, each with its line break.
func lastLines(text string, n int) string {
	lines := strings.SplitAfter(text, "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "")
}

// LoadOwed reads what Heya owes heya of drafts: a draft the friend sent
// or dropped whose word heya has not taken yet, by id, "sent" or "dismissed".
// Kept so a restart neither shows the card again nor sends it twice
// (codex-sol's review); nothing there, or a line not so, is nothing owed.
func LoadOwed(path string) map[int64]string {
	owed := map[int64]string{}
	data, err := os.ReadFile(path)
	if err != nil {
		return owed
	}
	for _, line := range strings.Split(string(data), "\n") {
		idText, status, ok := strings.Cut(strings.TrimSpace(line), " ")
		id, err := strconv.ParseInt(idText, 10, 64)
		if ok && err == nil && id > 0 && (status == "sent" || status == "dismissed") {
			owed[id] = status
		}
	}
	return owed
}

// SaveOwed keeps owed at path, whole, or removes the file when nothing is.
func SaveOwed(path string, owed map[int64]string) error {
	if len(owed) == 0 {
		err := os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	ids := make([]int64, 0, len(owed))
	for id := range owed {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	var b strings.Builder
	for _, id := range ids {
		fmt.Fprintf(&b, "%d %s\n", id, owed[id])
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".feedback-owed-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(b.String()); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
