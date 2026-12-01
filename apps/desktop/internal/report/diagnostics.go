package report

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// DiagnosticsName is the check-up's file in a feedback report.
const DiagnosticsName = "diagnostics.json"

// A doctor's screen keeps this many of its last lines, each cut to this many
// characters.
const (
	diagnosticsScreenLines = 20
	diagnosticsScreenWidth = 160
)

// CleanDiagnostics rebuilds the check-up's JSON from what goes and nothing
// else: a check's id and status, and of its data only the keys the
// whitelist names, their values made fit to send. It is the same way
// cleanLogLine keeps only what is known to hold nothing of the user's: what
// is not named here is left out, never passed through. The screen the
// start check leaves is kept only for a failed agent-start, with ANSI gone,
// the home folder and user name taken out, secrets masked and each line cut.
func CleanDiagnostics(data []byte, home string) (string, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var doc map[string]any
	if err := dec.Decode(&doc); err != nil {
		return "", err
	}
	if _, err := dec.Token(); err != io.EOF {
		return "", errors.New("report: diagnostics carry more than one value")
	}
	out := map[string]any{}
	// heya writes at as an ISO 8601 time; anything else is not kept.
	if at, ok := doc["at"].(string); ok {
		if _, err := time.Parse(time.RFC3339Nano, at); err == nil {
			out["at"] = at
		}
	}
	if version, ok := doc["version"].(string); ok && versionShape.MatchString(version) {
		out["version"] = version
	}
	// The App's own version, which is what the friend sees in the check-up;
	// version keeps the engine heya's.
	if version, ok := doc["appVersion"].(string); ok && versionShape.MatchString(version) {
		out["appVersion"] = version
	}
	checks, _ := doc["checks"].([]any)
	clean := make([]any, 0, len(checks))
	for _, item := range checks {
		check, ok := item.(map[string]any)
		if !ok {
			continue
		}
		id, _ := check["id"].(string)
		status, _ := check["status"].(string)
		if !diagnosticsIDShape.MatchString(id) || !diagnosticsStatus[status] {
			continue
		}
		entry := map[string]any{"id": id, "status": status}
		if fields, ok := check["data"].(map[string]any); ok {
			if kept := cleanDiagnosticsData(id, status, fields, home); len(kept) > 0 {
				entry["data"] = kept
			}
		}
		clean = append(clean, entry)
	}
	out["checks"] = clean
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		return "", err
	}
	return strings.TrimRight(buf.String(), "\n") + "\n", nil
}

// The keys Heya's checkup really writes into data (src/setup/heya-doctor.ts),
// spelled exactly as it writes them. keys not named here never go.
var (
	diagnosticsIDShape     = regexp.MustCompile(`^[a-z][a-z0-9-]{0,40}$`)
	diagnosticsStatus      = map[string]bool{"ok": true, "warn": true, "fail": true, "skip": true}
	versionShape           = regexp.MustCompile(`^v?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]{1,20})?$`)
	signalShape            = regexp.MustCompile(`^(?:SIG)?[A-Z][A-Z0-9]{1,10}$`)
	reasonShape            = regexp.MustCompile(`^[a-z][a-z0-9]*(?:_[a-z0-9]+){0,8}$`)
	diagnosticsPathShape   = regexp.MustCompile(`^~?/[^\s"'<>|]{1,500}$`)
	diagnosticsVersionKeys = map[string]bool{
		"version": true, "recordedVersion": true, "minVersion": true,
	}
	diagnosticsPathKeys  = map[string]bool{"whence": true, "path": true}
	diagnosticsCountKeys = map[string]bool{
		"queued": true, "stuck": true, "errored": true, "exitsLastHour": true,
		"read": true, "denied": true, "daysSinceContact": true, "taskId": true, "leftover": true,
	}
	diagnosticsExitKeys = map[string]bool{"exit_code": true, "lastExitCode": true}
	diagnosticsBoolKeys = map[string]bool{"signedIn": true}
	diagnosticsEnums    = map[string]map[string]bool{
		"launchAgent": {"loaded": true, "installed": true, "missing": true, "unknown": true},
		"state":       {"ok": true, "unjoined": true, "revoked": true, "offline": true, "invalid": true},
		"agent":       {"claude": true, "codex": true},
	}
)

// cleanDiagnosticsData keeps the whitelisted keys of one check's data.
func cleanDiagnosticsData(id, status string, data map[string]any, home string) map[string]any {
	out := map[string]any{}
	for key, value := range data {
		switch {
		case key == "signal":
			if text, ok := value.(string); ok && signalShape.MatchString(text) {
				out[key] = text
			}
		case key == "reason":
			if text, ok := value.(string); ok && reasonShape.MatchString(text) {
				out[key] = text
			}
		case diagnosticsVersionKeys[key]:
			if text, ok := value.(string); ok && versionShape.MatchString(text) {
				out[key] = text
			}
		case diagnosticsPathKeys[key]:
			if kept := diagnosticsPaths(value, home); kept != nil {
				out[key] = kept
			}
		case diagnosticsCountKeys[key], diagnosticsExitKeys[key]:
			if n, ok := diagnosticsInt(value); ok {
				out[key] = n
			}
		case diagnosticsBoolKeys[key]:
			if flag, ok := value.(bool); ok {
				out[key] = flag
			}
		case diagnosticsEnums[key] != nil:
			if text, ok := value.(string); ok && diagnosticsEnums[key][text] {
				out[key] = text
			}
		case key == "screen" && id == "agent-start" && status == "fail":
			out[key] = diagnosticsScreen(value, home)
		}
	}
	return out
}

func diagnosticsInt(value any) (int64, bool) {
	switch value := value.(type) {
	case json.Number:
		n, err := value.Int64()
		return n, err == nil
	case float64:
		n := int64(value)
		return n, float64(n) == value
	case int:
		return int64(value), true
	case int64:
		return value, true
	}
	return 0, false
}

// diagnosticsPaths keeps one path or a list of them, each a path after the
// home folder became ~; another string goes, a list keeps the paths it has.
func diagnosticsPaths(value any, home string) any {
	keep := func(v any) (any, bool) {
		text, ok := v.(string)
		if !ok {
			return nil, false
		}
		if home != "" {
			text = strings.ReplaceAll(text, strings.TrimRight(home, "/"), "~")
		}
		if !diagnosticsPathShape.MatchString(text) {
			return nil, false
		}
		return text, true
	}
	if text, ok := value.(string); ok {
		if kept, ok := keep(text); ok {
			return kept
		}
		return nil
	}
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	kept := make([]any, 0, len(list))
	for _, item := range list {
		if path, ok := keep(item); ok {
			kept = append(kept, path)
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

var (
	ansiEscape       = regexp.MustCompile(`\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])`)
	diagnosticsEmail = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	// The secret shapes heya's own security code masks, and key=value ones.
	diagnosticsSecrets = []*regexp.Regexp{
		regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{8,}`),
		regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{8,}`),
		regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{8,}`),
		regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{8,}`),
		regexp.MustCompile(`\bAKIA[0-9A-Z]{12,}`),
	}
	// A value under a key named for a secret: the key may carry a prefix
	// (ANTHROPIC_AUTH_TOKEN, access_token) and quotes as JSON has them, and a
	// Bearer after the key is the secret too.
	diagnosticsSecretValue = regexp.MustCompile(`(?i)(["']?[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|auth)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?(?:bearer\s+)?)([^\s"',;}]+)`)
	diagnosticsBearer      = regexp.MustCompile(`(?i)\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}`)
	diagnosticsJWT         = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b`)
	diagnosticsHex         = regexp.MustCompile(`\b[0-9a-fA-F]{32,}\b`)
)

// The Mac's own names, host name and computer name: a screen showing either
// tells whose Mac it is.
func diagnosticsHosts() []string {
	names := []string{}
	if name, err := os.Hostname(); err == nil && name != "" {
		names = append(names, name)
	}
	if out, err := exec.Command("scutil", "--get", "ComputerName").Output(); err == nil {
		if name := strings.TrimSpace(string(out)); name != "" {
			names = append(names, name)
		}
	}
	seen := map[string]bool{}
	kept := make([]string, 0, len(names))
	for _, name := range names {
		for _, variant := range []string{name, strings.TrimSuffix(name, ".local")} {
			if variant != "" && !seen[variant] {
				seen[variant] = true
				kept = append(kept, variant)
			}
		}
	}
	sort.Slice(kept, func(i, j int) bool { return len(kept[i]) > len(kept[j]) })
	return kept
}

// diagnosticsScreen keeps the last lines of the screen, each cleaned: ANSI
// and every control character gone, the home folder, user name and host
// names out, secrets masked, and cut to the width. Lines a terminal wrapped
// are joined before masking.
func diagnosticsScreen(value any, home string) []string {
	var lines []string
	switch value := value.(type) {
	case string:
		lines = strings.Split(value, "\n")
	case []any:
		for _, item := range value {
			if text, ok := item.(string); ok {
				lines = append(lines, text)
			}
		}
	}
	lines = unwrapScreen(lines)
	if len(lines) > diagnosticsScreenLines {
		lines = lines[len(lines)-diagnosticsScreenLines:]
	}
	user := ""
	if home = strings.TrimRight(home, "/"); home != "" {
		user = filepath.Base(home)
	}
	hosts := diagnosticsHosts()
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		line = ansiEscape.ReplaceAllString(line, "")
		line = strings.Map(func(r rune) rune {
			if r < 0x20 || r == 0x7f {
				return -1
			}
			return r
		}, line)
		line = diagnosticsEmail.ReplaceAllString(line, "<email>")
		if home != "" {
			line = strings.ReplaceAll(line, home, "~")
		}
		if user != "" && user != "/" && user != "." {
			line = regexp.MustCompile(`\b`+regexp.QuoteMeta(user)+`\b`).ReplaceAllString(line, "<user>")
		}
		for _, host := range hosts {
			line = strings.ReplaceAll(line, host, "<host>")
		}
		line = Scrub(line, home)
		for _, pattern := range diagnosticsSecrets {
			line = pattern.ReplaceAllString(line, "<secret>")
		}
		line = diagnosticsSecretValue.ReplaceAllString(line, "$1<secret>")
		line = diagnosticsBearer.ReplaceAllString(line, "$1<secret>")
		line = diagnosticsJWT.ReplaceAllString(line, "<secret>")
		// A run of only letters is a word or a repeated line, not a hash.
		line = diagnosticsHex.ReplaceAllStringFunc(line, func(text string) string {
			if strings.ContainsAny(text, "0123456789") {
				return "<secret>"
			}
			return text
		})
		kept = append(kept, cutRunes(line, diagnosticsScreenWidth))
	}
	if kept == nil {
		kept = []string{}
	}
	return kept
}

// unwrapScreen joins a row that filled the terminal's width with the row that
// continues it, so a secret split across them is seen whole.
const diagnosticsScreenFullWidth = 80

func unwrapScreen(lines []string) []string {
	joined := make([]string, 0, len(lines))
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		for i+1 < len(lines) && utf8.RuneCountInString(lines[i]) >= diagnosticsScreenFullWidth {
			i++
			line += lines[i]
		}
		joined = append(joined, line)
	}
	return joined
}

// cutRunes is the first n characters of s.
func cutRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}
