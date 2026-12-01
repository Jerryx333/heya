// Package report is what Heya for friends tells the people who make it (// 2026-11-06「ikaga…似乎有上报一些东西，我们是不是可以参考做一下」, decided
//): after it quit unexpectedly, the crash report the user agreed to
// send, and the feedback they write. Both go to the relay's /v1/reports
// (heya-relay docs/deploy.md), anonymously, as Ikaga's go to Mon:
//
//   - which Heya (applog.Build), the system's version and the Mac's model;
//   - a crash report: the newest three crash logs applog kept in crashes/,
//     the Go runtime's and macOS's, from their start;
//   - the end of heya.log, which a crash report always and feedback, as the
//     user chooses, carries;
//   - feedback: the user's words, as written.
//
// Of what Heya and macOS wrote only what is known to say nothing of the user
// goes, as Ikaga's reports carry where in its code it broke and not what it
// was doing (codex-sol's reviews): of a Go crash log, the runtime's own words
// and the stacks, and what a panic was given only in a form the runtime
// makes, without the names of types; of macOS's report, field by field at
// every depth, the crash, its threads' frames and registers and the images
// loaded, not their paths nor any name or reason in words; of heya.log, the
// fields Heya logs that hold no text of the user's, and of an error only how
// one of Heya's own starts, its HTTP status, heya's code when Heya knows it,
// and the kind of network trouble. Then the home folder's
// name, what follows a ? in an address and the addresses of other machines
// come out of what is left. Nothing else is sent: no usage, no identifier.
package report

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// What a crash report carries, within the relay's limits (2 MiB a report,
// 512 KiB a file, 256 KiB of log), JSON's quoting allowed for.
const (
	MaxFiles    = 3
	maxFile     = 384 << 10
	maxIPS      = 8 << 20
	maxLog      = 64 << 10
	maxBody     = 2 << 20
	pendingDays = 30
	sendWithin  = time.Minute
	reportedLog = ".reported"
)

// Report is what goes to /v1/reports: heya-relay's relay.Report.
type Report struct {
	Kind    string `json:"kind"` // crash or feedback
	App     string `json:"app"`
	OS      string `json:"os"`
	Model   string `json:"model"`
	Message string `json:"message,omitempty"`
	Files   []File `json:"files,omitempty"`
	Log     string `json:"log,omitempty"`
}

// File is a crash log, by its name in crashes/.
type File struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

// Choice is what the user said of crash reports: Ask until they answered
// the question after a crash, or switched it in Settings.
type Choice int

const (
	Ask Choice = iota
	On
	Off
)

// LoadChoice reads the choice kept at path; nothing there, or what this
// build does not know, is Ask.
func LoadChoice(path string) Choice {
	data, err := os.ReadFile(path)
	if err != nil {
		return Ask
	}
	switch strings.TrimSpace(string(data)) {
	case "on":
		return On
	case "off":
		return Off
	}
	return Ask
}

// SaveChoice keeps c at path, whole: a file of the user's alone.
func SaveChoice(path string, c Choice) error {
	word := map[Choice]string{On: "on", Off: "off"}[c]
	if word == "" {
		err := os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".crash-reports-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(word + "\n"); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Pending lists the crash logs in logDir's crashes/ no report has taken or
// left (Done), written in the last thirty days, newest first.
func Pending(logDir string, now time.Time) []string {
	dir := filepath.Join(logDir, "crashes")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	done := reported(dir)
	type crash struct {
		name string
		at   time.Time
	}
	var crashes []crash
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !entry.Type().IsRegular() || done[name] {
			continue
		}
		info, err := entry.Info()
		if err != nil || now.Sub(info.ModTime()) > pendingDays*24*time.Hour {
			continue
		}
		crashes = append(crashes, crash{name, info.ModTime()})
	}
	if len(crashes) == 0 {
		return nil
	}
	sort.Slice(crashes, func(i, j int) bool {
		if !crashes[i].at.Equal(crashes[j].at) {
			return crashes[i].at.After(crashes[j].at)
		}
		return crashes[i].name > crashes[j].name
	})
	names := make([]string, len(crashes))
	for i, c := range crashes {
		names[i] = c.name
	}
	return names
}

// Done notes names as taken by a report or left out of one, so Pending
// leaves them; the note forgets the logs applog has pruned since.
func Done(logDir string, names []string) error {
	dir := filepath.Join(logDir, "crashes")
	keep := reported(dir)
	for _, name := range names {
		keep[name] = true
	}
	var lines []string
	for name := range keep {
		if info, err := os.Lstat(filepath.Join(dir, name)); err == nil && info.Mode().IsRegular() {
			lines = append(lines, name)
		}
	}
	sort.Strings(lines)
	tmp, err := os.CreateTemp(dir, ".reported-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	for _, line := range lines {
		fmt.Fprintln(tmp, line)
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, reportedLog))
}

func reported(dir string) map[string]bool {
	done := map[string]bool{}
	data, err := os.ReadFile(filepath.Join(dir, reportedLog))
	if err != nil {
		return done
	}
	for _, name := range strings.Split(string(data), "\n") {
		if name = strings.TrimSpace(name); name != "" {
			done[name] = true
		}
	}
	return done
}

// Crash is the report of the crash logs names (Pending's, newest first):
// the first MaxFiles of them, and the end of heya.log.
func Crash(logDir, app string, names []string) Report {
	home, _ := os.UserHomeDir()
	r := Report{Kind: "crash", App: app}
	r.OS, r.Model = System()
	for _, name := range names {
		if len(r.Files) == MaxFiles {
			break
		}
		ips := strings.HasSuffix(name, ".ips")
		if !ips && !strings.HasSuffix(name, "-crash.log") {
			continue // applog keeps only these
		}
		// A Go crash log tells most at its start; macOS's must be whole
		// to read as JSON.
		limit := int64(maxFile * 2)
		if ips {
			limit = maxIPS
		}
		text, err := readStart(filepath.Join(logDir, "crashes", name), limit)
		if err != nil {
			continue
		}
		if ips {
			var ok bool
			if text, ok = cleanIPS(text); !ok {
				text = "（macOS 的这份报告读不成 JSON，没有发）\n" // l10n:content 发给作者的报告
			}
		} else {
			text = cleanGoCrash(text)
		}
		r.Files = append(r.Files, File{Name: name, Text: clip(Scrub(text, home), maxFile)})
	}
	r.Log = LogTail(logDir, home)
	return r
}

// FeedbackWithDiagnostics is the user's words, as written (MaxMessage at
// most, which the dialog checks), with which Heya and system they came from,
// and, with diagnostics, the end of heya.log and the check-up's cleaned JSON as
// diagnostics.json. The words and the log are as Feedback has them;
// doctor is already what CleanDiagnostics kept, and nothing is added.
func FeedbackWithDiagnostics(logDir, app, message string, diagnostics bool, doctor string) Report {
	r := Report{Kind: "feedback", App: app, Message: message}
	r.OS, r.Model = System()
	if diagnostics {
		home, _ := os.UserHomeDir()
		r.Log = LogTail(logDir, home)
	}
	if doctor != "" {
		r.Files = append(r.Files, File{Name: DiagnosticsName, Text: clip(doctor, maxFile)})
	}
	return r
}

// LogTail is the end of heya.log, maxLog at most, from the start of a line,
// each line cleaned (cleanLogLine) and scrubbed.
func LogTail(logDir, home string) string {
	f, err := os.Open(filepath.Join(logDir, "heya.log"))
	if err != nil {
		return ""
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	from := max(info.Size()-maxLog, 0)
	data, err := io.ReadAll(io.NewSectionReader(f, from, info.Size()-from))
	if err != nil {
		return ""
	}
	if from > 0 {
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		}
	}
	var out strings.Builder
	for _, line := range strings.Split(strings.ToValidUTF8(string(data), "�"), "\n") {
		if line = cleanLogLine(line); line != "" {
			out.WriteString(line + "\n")
		}
	}
	return clip(Scrub(out.String(), home), maxLog)
}

// readStart reads the first n bytes of the file at path, which must be a
// regular file.
func readStart(path string, n int64) (string, error) {
	f, err := openReport(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return "", errors.New("report: not a file")
	}
	data, err := io.ReadAll(io.LimitReader(f, n))
	if err != nil {
		return "", err
	}
	return strings.ToValidUTF8(string(data), "�"), nil
}

// clip cuts s to n bytes at most, between runes, saying it did.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	const more = "\n… (cut)\n"
	cut := max(n-len(more), 0)
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + more
}

var (
	// A home folder, as written and as JSON escapes it in macOS's reports.
	usersPath        = regexp.MustCompile(`/Users/[^/\s"'\\]+`)
	usersPathEscaped = regexp.MustCompile(`\\/Users\\/[^\\\s"']+`)
	// What follows ? in an address, up to the next space, quote or #.
	urlQuery = regexp.MustCompile(`(\b[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'\\?#]*)\?[^\s"'\\#]*`)
	ipv4     = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	ipv6     = regexp.MustCompile(`\[[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?:%[0-9A-Za-z_.]+)?\]`)
)

// Scrub takes out of s what could tell whose Mac wrote it: home (the
// user's home folder) and any other under /Users become ~, what follows ?
// in an address becomes …, and IP addresses but this Mac's own become
// x.x.x.x or [x::x].
func Scrub(s, home string) string {
	if home = strings.TrimRight(home, "/"); home != "" {
		s = strings.ReplaceAll(s, home, "~")
		s = strings.ReplaceAll(s, strings.ReplaceAll(home, "/", `\/`), "~")
	}
	s = usersPath.ReplaceAllString(s, "~")
	s = usersPathEscaped.ReplaceAllString(s, "~")
	s = urlQuery.ReplaceAllString(s, "$1?…")
	s = ipv6.ReplaceAllStringFunc(s, func(ip string) string {
		if ip == "[::1]" || ip == "[::]" {
			return ip
		}
		return "[x::x]"
	})
	return ipv4.ReplaceAllStringFunc(s, func(ip string) string {
		if ip == "127.0.0.1" || ip == "0.0.0.0" {
			return ip
		}
		return "x.x.x.x"
	})
}

// What of macOS's crash report goes, field by field (codex-sol's review):
// of its first line which App and system; of the report the exception, the
// termination's code, the threads' frames and registers, and the images
// loaded by name, version and address. A field with no shape here stays, as
// does a string its pattern does not take: the Mac's and its boot's
// identifiers, the owner's trials, paths, the names of threads and queues,
// the App's own words of why, the kernel's reasons.
type shape struct {
	number, flag bool
	text         *regexp.Regexp
	fields       map[string]*shape
	items        *shape
}

func textShape(pattern string) *shape {
	return &shape{text: regexp.MustCompile(`^(?:` + pattern + `)$`)}
}

// keep is what of v the shape takes, and whether it takes v at all: an
// object or a list always, of what it holds only what the shape takes.
func (s *shape) keep(v any) (any, bool) {
	switch v := v.(type) {
	case json.Number:
		return v, s.number
	case bool:
		return v, s.flag
	case string:
		return v, s.text != nil && s.text.MatchString(v)
	case map[string]any:
		if s.fields == nil {
			return nil, false
		}
		kept := map[string]any{}
		for key, value := range v {
			if field := s.fields[key]; field != nil {
				if value, ok := field.keep(value); ok {
					kept[key] = value
				}
			}
		}
		return kept, true
	case []any:
		if s.items == nil {
			return nil, false
		}
		kept := []any{}
		for _, item := range v {
			if item, ok := s.items.keep(item); ok {
				kept = append(kept, item)
			}
		}
		return kept, true
	}
	return nil, false
}

var (
	ipsNumber  = &shape{number: true}
	ipsFlag    = &shape{flag: true}
	ipsName    = textShape(`[A-Za-z0-9._+ -]{1,100}`) // an App's, a library's
	ipsVersion = textShape(`[A-Za-z0-9.() -]{1,40}`)
	ipsUUID    = textShape(`[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}`)
	ipsTime    = textShape(`\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})? [+-]\d{4}`)
	ipsBugType = textShape(`\d{1,4}`)
	// A frame's symbol, a function's name as C, Objective-C, C++, Swift and
	// Go write it, with no / or quote: a path cannot pass for one (Go's
	// under a package path go without their name; Heya's are in its own
	// crash log).
	ipsSymbol   = textShape(`[A-Za-z0-9_$+()\[\]:.,<>*&~#!=|-][A-Za-z0-9_$+()\[\]:.,<>*&~#!=| -]{0,299}`)
	ipsFrame    = &shape{fields: map[string]*shape{"imageIndex": ipsNumber, "imageOffset": ipsNumber, "symbol": ipsSymbol, "symbolLocation": ipsNumber, "inline": ipsFlag}}
	ipsRegister = &shape{fields: map[string]*shape{"value": ipsNumber, "matchesCrashFrame": ipsNumber}}
	ipsHeader   = &shape{fields: map[string]*shape{
		"app_name": ipsName, "app_version": ipsVersion, "build_version": ipsVersion, "bug_type": ipsBugType,
		"name": ipsName, "os_version": textShape(`[A-Za-z0-9 .()]{1,60}`), "platform": ipsNumber,
		"slice_uuid": ipsUUID, "timestamp": ipsTime,
	}}
	ipsReport = &shape{fields: map[string]*shape{
		"bug_type": ipsBugType, "captureTime": ipsTime, "cpuType": textShape(`[A-Za-z0-9_-]{1,20}`),
		"exception": {fields: map[string]*shape{
			"type": textShape(`EXC_[A-Z_]{1,40}`), "signal": textShape(`SIG[A-Z0-9]{1,10}`),
			"codes": textShape(`0x[0-9a-f]{1,16}(, 0x[0-9a-f]{1,16}){0,7}`), "rawCodes": {items: ipsNumber},
			"subtype": textShape(`[A-Z_]{1,40}( at 0x[0-9a-f]{1,16})?( -> 0x[0-9a-f]{1,16})?( \([a-z ]{1,60}\))?`),
		}},
		"faultingThread": ipsNumber, "isCorpse": {number: true, flag: true},
		"lastExceptionBacktrace": {items: ipsFrame},
		"modelCode":              textShape(`[A-Za-z0-9,]{1,30}`),
		"osVersion": {fields: map[string]*shape{
			"train": textShape(`[A-Za-z]{1,10} [0-9.]{1,10}`), "build": textShape(`[0-9A-Za-z]{1,12}`),
			"releaseType": textShape(`[A-Za-z ]{1,20}`), "isEmbedded": ipsFlag,
		}},
		"procName": ipsName, "procRole": textShape(`[A-Za-z]{1,30}`),
		"sharedCache": {fields: map[string]*shape{"base": ipsNumber, "size": ipsNumber, "uuid": ipsUUID}},
		"termination": {fields: map[string]*shape{
			"flags": ipsNumber, "code": ipsNumber, "namespace": textShape(`[A-Z_]{1,40}`),
			"indicator": textShape(`[A-Za-z ]{1,40}: \d{1,10}`), "byProc": ipsName, "byPid": ipsNumber,
		}},
		"threads": {items: &shape{fields: map[string]*shape{
			"id": ipsNumber, "triggered": ipsFlag, "frames": {items: ipsFrame},
			"threadState": {fields: map[string]*shape{
				"flavor": textShape(`[A-Z0-9_]{1,40}`), "x": {items: ipsRegister},
				"pc": ipsRegister, "lr": ipsRegister, "sp": ipsRegister, "fp": ipsRegister, "far": ipsRegister, "cpsr": ipsRegister,
				"esr": {fields: map[string]*shape{"value": ipsNumber, "description": textShape(`[A-Za-z0-9 ()-]{1,100}`)}},
			}},
		}}},
		"translated": ipsFlag, "uptime": ipsNumber,
		"usedImages": {items: &shape{fields: map[string]*shape{
			"source": textShape(`[A-Z]{1,2}`), "arch": textShape(`[a-z0-9_]{1,20}`), "base": ipsNumber, "size": ipsNumber,
			"uuid": ipsUUID, "name": ipsName, "CFBundleIdentifier": textShape(`[A-Za-z0-9.-]{1,100}`),
			"CFBundleShortVersionString": ipsVersion, "CFBundleVersion": ipsVersion,
		}}},
		"version": ipsNumber,
	}}
)

// cleanIPS keeps what ipsHeader and ipsReport take of a macOS crash report,
// a line of JSON and then the report's JSON; one that does not read so is
// not sent.
func cleanIPS(text string) (string, bool) {
	headLine, body, ok := strings.Cut(text, "\n")
	if !ok {
		return "", false
	}
	head, ok := keepJSON(headLine, ipsHeader, false)
	if !ok {
		return "", false
	}
	report, ok := keepJSON(body, ipsReport, true)
	if !ok {
		return "", false
	}
	return head + "\n" + report + "\n", true
}

// keepJSON reads one JSON object, numbers as written, and writes what s
// takes of it.
func keepJSON(text string, s *shape, indent bool) (string, bool) {
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return "", false
	}
	if _, err := dec.Token(); err != io.EOF {
		return "", false
	}
	if _, object := v.(map[string]any); !object {
		return "", false
	}
	kept, _ := s.keep(v)
	out, ok := encode(kept, indent)
	return string(out), ok
}

func encode(v any, indent bool) (json.RawMessage, bool) {
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if indent {
		enc.SetIndent("", "  ")
	}
	if enc.Encode(v) != nil {
		return nil, false
	}
	return bytes.TrimRight(out.Bytes(), "\n"), true
}

// The lines of a Go crash log that go: the runtime's own (what it panicked
// or died of, signals, registers) and the stacks. What a panic was given
// goes only in a form the runtime makes (an index out of range, a nil map…):
// as it is where what changes is numbers, as its kind alone where it names
// types, since a type's name and a file's look alike; anything else may be
// the user's, as a file's name in an error, though it start "runtime
// error:" (codex-sol's reviews).
var (
	goNum      = `-?\d{1,20}`
	goBuild    = regexp.MustCompile(`^Heya [\x20-\x7e]{1,120}, started [0-9TZ:.+-]{1,40}$`)
	goPanic    = regexp.MustCompile(`^(\t*panic: )(.*?)( \[[a-z, ]{1,40}\])?$`)
	goRuntimeV = regexp.MustCompile(`^(?:` + strings.Join([]string{
		`runtime error: index out of range( \[` + goNum + `\]( with length \d{1,20})?)?`,
		`runtime error: slice bounds out of range( \[[0-9:-]{1,64}\]( with (length|capacity) \d{1,20})?)?`,
		`runtime error: cannot convert slice with length ` + goNum + ` to array or pointer to array with length \d{1,20}`,
		`runtime error: (invalid memory address or nil pointer dereference|integer divide by zero|integer overflow|negative shift amount)`,
		`runtime error: (makeslice: (len|cap)|makechan: size|growslice: len|unsafe\.(Slice|String): len) out of range`,
		`runtime error: unsafe\.(Slice|String): ptr is nil and len is not zero`,
		`assignment to entry in nil map`,
		`send on closed channel`,
		`close of (closed|nil) channel`,
	}, "|") + `)$`)
	goRuntimeTyped = regexp.MustCompile(`^(runtime error: (hash of unhashable|comparing uncomparable) type |interface conversion: )`)
	goRuntime      = regexp.MustCompile(`^(fatal error: [A-Za-z0-9 ,.:()!_=-]{1,200}|runtime: [A-Za-z0-9 ,.:()\[\]=*_+-]{1,200}|SIG[A-Z0-9]{1,10}: [a-z ]{1,60}|PC=0x[0-9a-f]+ m=[0-9a-z]+ sigcode=-?\d+( addr=0x[0-9a-f]+)?|signal arrived during [a-z ]{1,60}|\[signal [A-Za-z0-9 :=]{1,160}\]|[a-z0-9]{1,6} +0x[0-9a-f]+|exit status \d+|-----)$`)
	goGoroutine    = regexp.MustCompile(`^goroutine \d+( gp=0x[0-9a-f]+ m=[0-9a-z]+ mp=0x[0-9a-f]+| gp=0x[0-9a-f]+ m=nil)? \[[A-Za-z0-9 ,.():_-]{1,100}\]:$`)
	goFrame        = regexp.MustCompile(`^[\w./*()\[\],~%-]{1,300}\([0-9a-fx{}, ?.]{0,300}\)$`)
	goFile         = regexp.MustCompile(`^\t[^\s]{1,300}\.(go|s|c|h):\d+( \+0x[0-9a-f]+)?( fp=0x[0-9a-f]+ sp=0x[0-9a-f]+ pc=0x[0-9a-f]+)?$`)
	goCreatedBy    = regexp.MustCompile(`^created by [\w./*()\[\],~-]{1,300}( in goroutine \d+)?$`)
	goElided       = regexp.MustCompile(`^\.\.\.(\d+ frames elided|additional frames elided)\.\.\.$`)
)

// cleanGoCrash keeps the lines of a Go crash log that go; a run of others
// becomes one line saying how many went.
func cleanGoCrash(text string) string {
	var out strings.Builder
	dropped := 0
	flush := func() {
		if dropped > 0 {
			fmt.Fprintf(&out, "（去掉 %d 行）\n", dropped) // l10n:content 发给作者的报告
			dropped = 0
		}
	}
	stacks := false
	for i, line := range strings.Split(strings.TrimRight(text, "\n"), "\n") {
		keep := line
		switch {
		case line == "":
		case i == 0 && goBuild.MatchString(line):
		case goGoroutine.MatchString(line) || line == "runtime stack:":
			stacks = true
		case stacks && (goFrame.MatchString(line) || goFile.MatchString(line) || goCreatedBy.MatchString(line) || goElided.MatchString(line)):
		case goRuntime.MatchString(line):
		default:
			m := goPanic.FindStringSubmatch(line)
			if m == nil {
				keep = ""
				break
			}
			switch kind := goRuntimeTyped.FindString(m[2]); {
			case goRuntimeV.MatchString(m[2]):
			case kind != "":
				keep = m[1] + kind + "…" + m[3]
			default:
				keep = m[1] + "（内容去掉了）" + m[3] // l10n:content 发给作者的报告
			}
		}
		if keep == "" && line != "" {
			dropped++
			continue
		}
		flush()
		out.WriteString(keep + "\n")
	}
	flush()
	return out.String()
}

// The fields of heya.log's lines that go: what Heya logs that holds no
// text of the user's. Of an error only how one of Heya's own starts goes
// (logErrs), with an HTTP status and the kind of network trouble: what
// follows, an inner error's or a server's words, may be the user's, and
// another error, as an image's, may name the user's file.
var (
	logKeys = map[string]bool{"time": true, "level": true, "msg": true, "kind": true, "request": true, "status": true, "took": true, "state": true, "note": true, "relay": true, "build": true, "pid": true, "for": true, "visible": true, "minimized": true, "focused": true, "after": true, "live": true, "inuse": true, "idle": true, "released": true, "sys": true, "gcs": true, "logs": true, "version": true, "dir": true, "path": true, "stacks": true}
	logErrs = []string{
		"heyaapi: server returned", "heyaapi: request failed", "heyaapi: invalid request",
		"heyaapi: malformed response", "heyaapi: base URL must be an http(s) origin", "heyaapi: make client id",
		"updates: reading the manifest", "updates: the manifest is too large", "updates: the manifest of version",
		"updates: GET", "updates: unpacking the archive", "updates: no Info.plist in the archive",
		"updates: reading Info.plist", "updates: Info.plist is too large", "updates: closed", "updates: version checked",
		"report: the relay could not be reached", "report: too many reports for now",
		"report: the relay is busy or full", "report: the relay did not take it", "report: not a file",
	}
	logErrStatus = regexp.MustCompile(`(^ |: )([1-5]\d\d)\b(.*)$`)
	// heya's codes for a failure that Heya's code tells apart (appstate,
	// features; TestHeyaCodesAreTheOnesHeyaTellsApart keeps the list whole);
	// another, which heya may write in words, goes not.
	heyaCodes = map[string]bool{
		"backend-too-old": true, "api-incompatible": true,
		"activation-required": true, "forbidden": true,
		"task-safeguarded": true,
		// the skills page (appstate/skills.go)
		"blocked": true, "unmanaged": true, "network": true, "unknown-skill": true, "signature": true, "rollback": true, "needs-confirm": true, "integrity": true, "too-large": true, "plan-gone": true, "unsafe-path": true, "conflict": true, "incompatible": true, "builtin": true,
		"aiw-config": true, "aiw-state": true, "allow": true, "attachment": true, "attachment-limit": true,
		"busy": true, "closed": true, "cwd": true, "cwd-private": true, "deploy-failed": true, "effort": true,
		"exists": true, "invalid": true, "local-only": true, "model": true, "model-sync": true, "no-records": true,
		"no-research": true, "not-found": true, "pending": true, "plugin-down": true, "plugin-timeout": true,
		"prompt": true, "prompt-secret": true, "reply": true, "research-failed": true, "research-timeout": true,
		"revoked": true, "seat": true, "seat-busy": true, "seat-kind-conflict": true, "seat-lead": true,
		"seat-model": true, "seat-switch": true, "seats": true, "source-paused": true, "starting": true, "state-changed": true, "title": true,
		// New task's 电脑 (appstate/actions.go describeTaskCreate).
		"computer": true, "computer-off": true, "computer-offline": true, "computer-full": true, "computer-agent": true, "computer-repo": true,
		"computer-dir": true, "computer-key": true, "computer-busy": true, "computer-files": true, "computer-lock": true, "machine-account": true,
		// An exact task's refusals (: the task-options cells' whys) and a paused lead (describeTaskCreate).
		"computer-old": true, "model-missing": true, "effort-unsupported": true, "seat-private": true, "lock-maker": true,
		"unsupported-kind": true, "metered-consent": true, "seat-disabled": true,
		// Heya's own, for a connection message said again in another language.
		"pairing-address": true, "pairing-expired": true, "pairing-invalid": true, "pairing-malformed": true, "pairing-version": true, "transport": true,
		// A message that has not gone out: already taken, or behind a start still on its way (appstate/queue_delivery.go).
		"sent": true, "dependent": true,
	}
	netTrouble = []string{"connection refused", "connection reset by peer", "i/o timeout", "no such host", "network is unreachable", "no route to host", "host is down", "TLS handshake timeout", "certificate", "context deadline exceeded", "context canceled", "Client.Timeout exceeded", "server misbehaving", "broken pipe", "EOF"}
)

// cleanLogErr is what of an error in heya.log goes: how one of Heya's own
// starts (logErrs), an HTTP status after it with heya's code when Heya
// knows it (heyaCodes), or else the kind of network trouble; "" for another.
// No words of a server's go, not even the reason after a status.
func cleanLogErr(text string) string {
	for _, start := range logErrs {
		if !strings.HasPrefix(text, start) {
			continue
		}
		rest := text[len(start):]
		if m := logErrStatus.FindStringSubmatch(rest); m != nil {
			out := start + m[1] + m[2]
			if code := strings.TrimPrefix(m[3], " "); start == "heyaapi: server returned" && heyaCodes[code] {
				out += " " + code
			}
			return out
		}
		for _, trouble := range netTrouble {
			if strings.Contains(rest, trouble) {
				return start + " (" + trouble + ")"
			}
		}
		return start
	}
	return ""
}

// cleanLogLine keeps logKeys of a line of heya.log (slog's text: key=value,
// a value quoted when it must be) and what cleanLogErr keeps of an error; a
// line that does not read so is left out.
func cleanLogLine(line string) string {
	var out []string
	rest := line
	for rest != "" {
		key, after, ok := strings.Cut(rest, "=")
		if !ok || key == "" || strings.ContainsAny(key, " \"") {
			return ""
		}
		value, tail, ok := logValue(after)
		if !ok {
			return ""
		}
		rest = strings.TrimPrefix(tail, " ")
		switch {
		case logKeys[key]:
			out = append(out, key+"="+value)
		case key == "err":
			text := value
			if unquoted, err := strconv.Unquote(value); err == nil {
				text = unquoted
			}
			if kept := cleanLogErr(text); kept != "" {
				out = append(out, key+"="+strconv.Quote(kept))
			} else {
				out = append(out, key+"=（去掉了）") // l10n:content 发给作者的报告
			}
		}
	}
	if len(out) == 0 || !strings.HasPrefix(out[0], "time=") {
		return ""
	}
	return strings.Join(out, " ")
}

// logValue reads a value at the start of s: quoted as Go quotes, or up to
// the next space.
func logValue(s string) (value, rest string, ok bool) {
	if !strings.HasPrefix(s, `"`) {
		value, rest, _ = strings.Cut(s, " ")
		return value, " " + rest, true
	}
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return s[:i+1], s[i+1:], true
		}
	}
	return "", "", false
}
