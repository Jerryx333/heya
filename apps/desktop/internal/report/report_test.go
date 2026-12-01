package report

import (
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestScrubTakesOutWhoseMacItIs: the home folder's name, as written and as
// JSON escapes it, and any other under /Users; what follows ? in an address;
// and other machines' addresses. This Mac's own and the rest stay.
func TestScrubTakesOutWhoseMacItIs(t *testing.T) {
	for in, want := range map[string]string{
		"stacks=/Users/jane/Library/Application Support/Heya/hangs/1.txt":        "stacks=~/Library/Application Support/Heya/hangs/1.txt",
		`"procPath":"\/Users\/jane\/Downloads\/Heya.app\/Contents\/MacOS\/Heya"`: `"procPath":"~\/Downloads\/Heya.app\/Contents\/MacOS\/Heya"`,
		`"path":"\/Users\/other\/Library\/x.dylib"`:                              `"path":"~\/Library\/x.dylib"`,
		"/Users/other/x and /Users/jane":                                         "~/x and ~",
		`err="heyaapi: request failed: Post \"http://127.0.0.1:8790/api/attachments?name=%E6%8A%A4%E7%85%A7.jpg\": dial tcp 127.0.0.1:8790: connect: connection refused"`: `err="heyaapi: request failed: Post \"http://127.0.0.1:8790/api/attachments?…\": dial tcp 127.0.0.1:8790: connect: connection refused"`,
		"GET https://example.com/a?b=c#d ok":                                "GET https://example.com/a?…#d ok",
		"dial tcp 192.168.1.23:8790 and 10.0.0.1, not 127.0.0.1 or 0.0.0.0": "dial tcp x.x.x.x:8790 and x.x.x.x, not 127.0.0.1 or 0.0.0.0",
		"dial tcp [fe80::1c2b:3aff:fe4d:5e6f%en0]:8790, [::1]:8790":         "dial tcp [x::x]:8790, [::1]:8790",
		"Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3":                        "Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3",
		"panic: index out of range [5] with length 3":                       "panic: index out of range [5] with length 3",
	} {
		if got := Scrub(in, "/Users/jane"); got != want {
			t.Errorf("Scrub(%q)\n got %q\nwant %q", in, got, want)
		}
	}
	if got := Scrub("/Users/jane/x", ""); got != "~/x" {
		t.Errorf("without a home: %q", got)
	}
}

const ipsFirstLine = `{"app_name":"Heya","timestamp":"2026-11-06 10:10:10.00 +0700","app_version":"0.3.0","bug_type":"309","os_version":"macOS 26.4 (25E246)","incident_id":"6F2B"}`

// TestMacOSReportsKeepOnlyTheCrash: of the first line which App and system,
// of the report the crash, its threads' frames and registers and images
// without their paths, numbers as they were, field by field: not a name of
// a thread or queue, the App's words, the kernel's reasons or a field
// unknown, at whatever depth; one that is not whole JSON is not sent.
func TestMacOSReportsKeepOnlyTheCrash(t *testing.T) {
	body := `{
  "uptime" : 1000,
  "procStartAbsTime" : 123456789012345678,
  "crashReporterKey" : "0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9",
  "sleepWakeUUID" : "11111111-2222-3333-4444-555555555555",
  "trialInfo" : {"rollouts" : [{"rolloutId" : "x"}]},
  "asi" : {"AppKit" : ["reason: '\/Users\/jane\/Documents\/secret.pdf'"]},
  "procPath" : "\/Users\/jane\/Applications\/Heya.app\/Contents\/MacOS\/Heya",
  "exception" : {"type" : "EXC_BAD_ACCESS", "signal" : "SIGSEGV", "subtype" : "KERN_INVALID_ADDRESS at 0x0000000000000000", "message" : "客户甲合同.pdf"},
  "termination" : {"flags" : 0, "code" : 11, "namespace" : "SIGNAL", "indicator" : "Segmentation fault: 11", "byProc" : "exc handler", "reasons" : ["open customer-contract.pdf"], "details" : ["客户甲"]},
  "legacyInfo" : {"threadTriggered" : {"queue" : "客户甲合同.pdf"}},
  "threads" : [{"id" : 1, "triggered" : true, "name" : "客户甲合同.pdf", "queue" : "customer-contract.pdf", "frames" : [{"imageOffset" : 123456789012345678, "symbol" : "main.main", "imageIndex" : 0, "sourceFile" : "\/Volumes\/Private\/customer.go", "note" : "客户甲"}, {"imageOffset" : 11, "symbol" : "-[NSApplication run]", "imageIndex" : 1}, {"imageOffset" : 12, "symbol" : "std::__1::function<void ()>::operator()() const", "imageIndex" : 1}, {"imageOffset" : 13, "symbol" : "github.com\/egoist\/mygo\/ui.(*Context).Frame", "imageIndex" : 0}, {"imageOffset" : 14, "symbol" : "\/Volumes\/Private\/customer-contract.pdf", "imageIndex" : 0}, {"imageOffset" : 15, "symbol" : "Private\\customer-contract.pdf", "imageIndex" : 0}, {"imageOffset" : 16, "symbol" : "x\"customer-contract.pdf\"", "imageIndex" : 0}], "threadState" : {"flavor" : "ARM_THREAD_STATE64", "pc" : {"value" : 4310891520, "matchesCrashFrame" : 1}, "x" : [{"value" : 0}, {"value" : 7, "objc-selector" : "customerContract:"}], "esr" : {"value" : 2449473543, "description" : "(Data Abort) byte read Translation fault"}}}, "客户甲"],
  "usedImages" : [{"name" : "Heya", "path" : "\/Users\/jane\/Applications\/Heya.app\/Contents\/MacOS\/Heya", "base" : 4294967296, "uuid" : "6f1e0a52-3b1c-3d4e-8f9a-0b1c2d3e4f50", "customer" : "contract"}, {"name" : "客户甲合同.pdf", "base" : 0}],
  "bug_type" : "309"
}
`
	got, ok := cleanIPS(ipsFirstLine + "\n" + body)
	if !ok {
		t.Fatal("a whole report was not read")
	}
	head, rest, _ := strings.Cut(got, "\n")
	var header, fields map[string]json.RawMessage
	if json.Unmarshal([]byte(head), &header) != nil || json.Unmarshal([]byte(rest), &fields) != nil {
		t.Fatalf("not JSON:\n%s", got)
	}
	if _, ok := header["incident_id"]; ok || string(header["app_version"]) != `"0.3.0"` {
		t.Fatalf("header %s", head)
	}
	for key := range fields {
		if ipsReport.fields[key] == nil {
			t.Errorf("%s went", key)
		}
	}
	for _, want := range []string{`"-[NSApplication run]"`, `"std::__1::function<void ()>::operator()() const"`, `"imageOffset": 13`, `"KERN_INVALID_ADDRESS at 0x0000000000000000"`, `"Segmentation fault: 11"`, `"123456789012345678"`, `"main.main"`, `"value": 4310891520`, `"matchesCrashFrame": 1`, `"(Data Abort) byte read Translation fault"`, `"name": "Heya"`, `"6f1e0a52-3b1c-3d4e-8f9a-0b1c2d3e4f50"`} {
		if !strings.Contains(strings.ReplaceAll(rest, `"imageOffset": 123456789012345678`, `"123456789012345678"`), want) {
			t.Errorf("%s is missing:\n%s", want, rest)
		}
	}
	if string(fields["uptime"]) != "1000" || string(fields["bug_type"]) != `"309"` {
		t.Fatalf("the crash changed: %s", rest)
	}
	for _, gone := range []string{"jane", "secret", "0A1B2C3D", "客户", "customer", "contract", "Volumes", "Private", "egoist", "sourceFile", "objc-selector", "legacyInfo", "reasons", "message", "note"} {
		if strings.Contains(got, gone) {
			t.Errorf("%s went:\n%s", gone, got)
		}
	}
	for _, cut := range []string{ipsFirstLine + "\n" + body[:len(body)/2], "{}", ipsFirstLine, ipsFirstLine + "\n[1]", "not json\n{}"} {
		if text, ok := cleanIPS(cut); ok {
			t.Errorf("%.40q read as %q", cut, text)
		}
	}
}

// TestGoCrashLogsKeepTheRuntimesWordsAndTheStacks: what a panic was given
// goes only when the runtime made it; the stacks, signals and registers go;
// any other line is counted out.
func TestGoCrashLogsKeepTheRuntimesWordsAndTheStacks(t *testing.T) {
	in := `Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3, started 2026-11-06T04:10:10Z
panic: open /Users/jane/Documents/客户甲合同.pdf: no such file or directory [recovered]
	panic: runtime error: index out of range [5] with length 3
token=sk-secret and the chat's words

goroutine 1 gp=0x14000002380 m=0 mp=0x1030a4f40 [running]:
panic({0x102c3e1a0?, 0x14000010048?})
	/opt/homebrew/Cellar/go/1.27.3/libexec/src/runtime/panic.go:787 +0x124
main.(*App).checkCrashes(0x14000180000, 0x0)
	/Users/example/code/ai/heya/apps/desktop/ui_report.go:52 +0x1c fp=0x16fdfe8a0 sp=0x16fdfe880 pc=0x1029d4f2c
created by main.main in goroutine 1
	heya/apps/desktop/main.go:341 +0x2b8
...additional frames elided...
SIGABRT: abort
PC=0x18f0f2388 m=0 sigcode=0
signal arrived during cgo execution
r0      0x0
lr      0x18f129c28
`
	got := cleanGoCrash(in)
	for _, want := range []string{
		"Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3, started 2026-11-06T04:10:10Z\n",
		"panic: （内容去掉了） [recovered]\n",
		"\tpanic: runtime error: index out of range [5] with length 3\n",
		"（去掉 1 行）\n\ngoroutine 1 gp=0x14000002380",
		"main.(*App).checkCrashes(0x14000180000, 0x0)\n\t/Users/example/code/ai/heya/apps/desktop/ui_report.go:52 +0x1c fp=",
		"created by main.main in goroutine 1\n\theya/apps/desktop/main.go:341 +0x2b8\n...additional frames elided...\n",
		"SIGABRT: abort\nPC=0x18f0f2388 m=0 sigcode=0\nsignal arrived during cgo execution\nr0      0x0\nlr      0x18f129c28\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	if strings.Contains(got, "合同") || strings.Contains(got, "sk-secret") || strings.Contains(got, "jane") {
		t.Fatalf("the user's words went:\n%s", got)
	}
	// A fatal error in the runtime shows its own stack first.
	fatal := cleanGoCrash("fatal error: unexpected signal during runtime execution\n[signal SIGSEGV: segmentation violation code=0x2 addr=0x0 pc=0x1029d4f2c]\n\nruntime stack:\nruntime.throw({0x102c3e1a0?, 0x14000010048?})\n\truntime/panic.go:1101 +0x38 fp=0x16fdfe8a0 sp=0x16fdfe880 pc=0x1029d4f2c\n")
	if strings.Contains(fatal, "去掉") || !strings.Contains(fatal, "runtime stack:\nruntime.throw({0x102c3e1a0?, 0x14000010048?})\n\truntime/panic.go:1101") {
		t.Errorf("the runtime's stack:\n%s", fatal)
	}
	// A panic's value goes in the runtime's own forms alone, though it start
	// as the runtime's do: as it is where what changes is numbers, as its
	// kind where it names types.
	for value, want := range map[string]string{
		"runtime error: index out of range [5] with length 3":                          "runtime error: index out of range [5] with length 3",
		"runtime error: index out of range [-1]":                                       "runtime error: index out of range [-1]",
		"runtime error: slice bounds out of range [:5] with capacity 3":                "runtime error: slice bounds out of range [:5] with capacity 3",
		"runtime error: slice bounds out of range [3:2]":                               "runtime error: slice bounds out of range [3:2]",
		"runtime error: invalid memory address or nil pointer dereference":             "runtime error: invalid memory address or nil pointer dereference",
		"runtime error: integer divide by zero":                                        "runtime error: integer divide by zero",
		"runtime error: makeslice: len out of range":                                   "runtime error: makeslice: len out of range",
		"assignment to entry in nil map":                                               "assignment to entry in nil map",
		"close of closed channel":                                                      "close of closed channel",
		"runtime error: hash of unhashable type []string":                              "runtime error: hash of unhashable type …",
		"runtime error: hash of unhashable type string in customer.contract.pdf":       "runtime error: hash of unhashable type …",
		"runtime error: comparing uncomparable type /Volumes/Private/x":                "runtime error: comparing uncomparable type …",
		"interface conversion: interface {} is string, not int":                        "interface conversion: …",
		"interface conversion: x is y, not z: open customer-contract.pdf":              "interface conversion: …",
		"interface conversion: 客户甲 is string, not int":                                 "interface conversion: …",
		"runtime error: open /Volumes/Private/customer-contract.pdf":                   "（内容去掉了）",
		"runtime error: index out of range [5] with length 3 in customer-contract.pdf": "（内容去掉了）",
		"runtime error: integer divide by zero customer contract":                      "（内容去掉了）",
		"send on closed channel to /Volumes/x":                                         "（内容去掉了）",
	} {
		if got := cleanGoCrash("panic: " + value + "\n"); got != "panic: "+want+"\n" {
			t.Errorf("panic: %s\n got %q\nwant %q", value, got, want)
		}
	}
	for line, kept := range map[string]bool{
		"fatal error: all goroutines are asleep - deadlock!":     true,
		"runtime: goroutine stack exceeds 1000000000-byte limit": true,
		"-----": true,
		"runtime: sp=0x14000200380 stack=[0x14000200000, 0x14020200000]": true,
		"fatal error: open /Volumes/Private/customer-contract.pdf":       false,
		"runtime: /Users/jane/x":                                           false,
		"goroutine 7 gp=0x1400 m=nil [chan receive, 5 minutes]:":           true,
		`goroutine 7 [running, labels: {"file":"customer-contract.pdf"}]:`: false,
	} {
		got := cleanGoCrash(line + "\n")
		if strings.Contains(got, line) != kept {
			t.Errorf("%s, kept %v: %q", line, !kept, got)
		}
	}
	// Before the stacks, a line that looks like a frame is not one.
	if got := cleanGoCrash("Heya x, started y\npanic: x\nmain.f(0x1)\n"); strings.Contains(got, "main.f") {
		t.Fatalf("a frame before the stacks: %q", got)
	}
}

// TestLogLinesKeepWhatHoldsNoTextOfTheUsers: the fields Heya logs that hold
// none, and of an error only how one of Heya's own starts, with an HTTP
// status and heya's code, or the kind of network trouble.
func TestLogLinesKeepWhatHoldsNoTextOfTheUsers(t *testing.T) {
	for in, want := range map[string]string{
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="POST /api/attachments?…" took=3ms err="heyaapi: request failed: Post \"http://127.0.0.1:8790/api/attachments?name=a.png\": dial tcp 127.0.0.1:8790: connect: connection refused"`: `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="POST /api/attachments?…" took=3ms err="heyaapi: request failed (connection refused)"`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 404 not-found"`:                                                                                                         `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 404 not-found"`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 500 task customer contract failed"`:                                                                                     `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 500"`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="feedback not sent" err="report: the relay did not take it: 400 Bad Request customer-contract.pdf"`:                                                                                                        `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="feedback not sent" err="report: the relay did not take it: 400"`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 403 customer"`:                                                                                                          `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="request failed" request="GET /api/tasks/12" took=3ms err="heyaapi: server returned 403"`,
		`time=2026-11-06T11:10:10.123+07:00 level=ERROR msg="updates off" err="updates: GET https://relay.example.com/dl/heya/update-darwin-arm64.json: 404 Not Found"`:                                                                                               `time=2026-11-06T11:10:10.123+07:00 level=ERROR msg="updates off" err="updates: GET: 404"`,
		`time=2026-11-06T11:10:10.123+07:00 level=ERROR msg="updates off" err="updates: reading the manifest: invalid character 'c' looking for beginning of value"`:                                                                                                  `time=2026-11-06T11:10:10.123+07:00 level=ERROR msg="updates off" err="updates: reading the manifest"`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="crash report not sent" err="heyaapi: some new error: /Users/jane/x"`:                                                                                                                                       `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="crash report not sent" err=（去掉了）`,
		`time=2026-11-06T11:10:10.123+07:00 level=WARN msg="copy image" err="open /Users/jane/Desktop/护照.png: permission denied"`:                                                                                                                                     `time=2026-11-06T11:10:10.123+07:00 level=WARN msg="copy image" err=（去掉了）`,
		`time=2026-11-06T11:10:10.123+07:00 level=INFO msg=connection state=Online note="" title="我的任务" pid=12`:                                                                                                                                                       `time=2026-11-06T11:10:10.123+07:00 level=INFO msg=connection state=Online note="" pid=12`,
		`time=2026-11-06T11:10:10.123+07:00 level=INFO msg="say \"hi\"" kind=chat`:                                                                                                                                                                                    `time=2026-11-06T11:10:10.123+07:00 level=INFO msg="say \"hi\"" kind=chat`,
		`panic: something`:                   ``,
		`time=2026 level=INFO msg="unclosed`: ``,
		`level=INFO msg=quit`:                ``,
	} {
		if got := cleanLogLine(in); got != want {
			t.Errorf("cleanLogLine(%q)\n got %q\nwant %q", in, got, want)
		}
	}
}

func writeFile(t *testing.T, path, text string, at time.Time) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// TestPendingIsWhatNoReportTookNewestFirst: dotfiles, folders, links and
// logs older than thirty days are not pending, nor those Done noted; Done's
// note forgets logs pruned since.
func TestPendingIsWhatNoReportTookNewestFirst(t *testing.T) {
	dir := t.TempDir()
	crashes := filepath.Join(dir, "crashes")
	now := time.Date(2026, 11, 6, 12, 0, 0, 0, time.Local)
	if Pending(dir, now) != nil {
		t.Fatal("pending without crashes/")
	}
	writeFile(t, filepath.Join(crashes, "20261101-090000-crash.log"), "a", now.Add(-5*24*time.Hour))
	writeFile(t, filepath.Join(crashes, "Heya-2026-11-06-100000.ips"), "b", now.Add(-2*time.Hour))
	writeFile(t, filepath.Join(crashes, "20261106-110000-crash.log"), "c", now.Add(-time.Hour))
	writeFile(t, filepath.Join(crashes, "20260901-090000-crash.log"), "old", now.Add(-40*24*time.Hour))
	writeFile(t, filepath.Join(crashes, ".ips-seen"), "Heya-2026-11-06-100000.ips\n", now)
	os.Mkdir(filepath.Join(crashes, "folder"), 0o700)
	os.Symlink("/etc/hosts", filepath.Join(crashes, "link.log"))
	want := []string{"20261106-110000-crash.log", "Heya-2026-11-06-100000.ips", "20261101-090000-crash.log"}
	if got := Pending(dir, now); !reflect.DeepEqual(got, want) {
		t.Fatalf("pending %q", got)
	}
	if err := Done(dir, want[:2]); err != nil {
		t.Fatal(err)
	}
	if got := Pending(dir, now); !reflect.DeepEqual(got, want[2:]) {
		t.Fatalf("pending after Done %q", got)
	}
	os.Remove(filepath.Join(crashes, want[0]))
	if err := Done(dir, want[2:]); err != nil {
		t.Fatal(err)
	}
	note, _ := os.ReadFile(filepath.Join(crashes, ".reported"))
	if string(note) != "20261101-090000-crash.log\nHeya-2026-11-06-100000.ips\n" {
		t.Fatalf("the note: %q", note)
	}
	if info, _ := os.Stat(filepath.Join(crashes, ".reported")); info.Mode().Perm() != 0o600 {
		t.Fatalf("the note is %v", info.Mode().Perm())
	}
	if got := Pending(dir, now); got != nil {
		t.Fatalf("pending at the end %q", got)
	}
}

// TestTheChoiceIsKept: on and off are kept in a file of the user's alone,
// Ask is none; what this build does not know is Ask.
func TestTheChoiceIsKept(t *testing.T) {
	path := filepath.Join(t.TempDir(), "heya", "crash-reports")
	if LoadChoice(path) != Ask {
		t.Fatal("no file is not Ask")
	}
	for _, c := range []Choice{On, Off, Ask} {
		if err := SaveChoice(path, c); err != nil {
			t.Fatal(err)
		}
		if LoadChoice(path) != c {
			t.Fatalf("saved %v, read %v", c, LoadChoice(path))
		}
	}
	SaveChoice(path, On)
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("the file is %v", info.Mode().Perm())
	}
	os.WriteFile(path, []byte("sometimes\n"), 0o600)
	if LoadChoice(path) != Ask {
		t.Fatal("an unknown word is not Ask")
	}
}

// TestACrashReportCarriesTheNewestLogsAndTheLogsEnd: three crash logs at
// most, each cut to its size, scrubbed; heya.log's last 64 KiB from a line,
// scrubbed; and which Heya on which system.
func TestACrashReportCarriesTheNewestLogsAndTheLogsEnd(t *testing.T) {
	dir := t.TempDir()
	home, _ := os.UserHomeDir()
	now := time.Now()
	writeFile(t, filepath.Join(dir, "crashes", "4-crash.log"), "Heya 0.3.0, started …\npanic: runtime error: boom\n\ngoroutine 1 [running]:\nmain.main()\n\t"+home+"/x/main.go:1 +0x1\n", now)
	writeFile(t, filepath.Join(dir, "crashes", "3-crash.log"), strings.Repeat("goroutine 1 [running]:\n", 40000), now)
	writeFile(t, filepath.Join(dir, "crashes", "Heya-2.ips"), ipsFirstLine+"\n"+`{"crashReporterKey" : "0A1B", "uptime" : 1}`+"\n", now)
	writeFile(t, filepath.Join(dir, "crashes", "1-crash.log"), "the fourth", now)
	var log strings.Builder
	for i := 0; log.Len() < 100<<10; i++ {
		log.WriteString("time=2026-11-06 level=INFO msg=\"frames held\" stacks=" + home + "/Library/hangs/1.txt\n")
	}
	writeFile(t, filepath.Join(dir, "heya.log"), log.String(), now)
	r := Crash(dir, "Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3", []string{"4-crash.log", "3-crash.log", "Heya-2.ips", "1-crash.log"})
	if r.Kind != "crash" || r.App != "Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3" || !strings.HasPrefix(r.OS, "macOS ") || r.Model == "" {
		t.Fatalf("which Heya: %+v", r)
	}
	if len(r.Files) != MaxFiles || r.Files[0].Name != "4-crash.log" || r.Files[2].Name != "Heya-2.ips" {
		t.Fatalf("files %d", len(r.Files))
	}
	if strings.Contains(r.Files[0].Text, home) || !strings.Contains(r.Files[0].Text, "\t~/x/main.go:1 +0x1") {
		t.Fatalf("not scrubbed: %q", r.Files[0].Text)
	}
	if n := len(r.Files[1].Text); n > maxFile || !strings.HasSuffix(r.Files[1].Text, "… (cut)\n") {
		t.Fatalf("a long log is %d bytes, ending %q", n, r.Files[1].Text[n-20:])
	}
	if strings.Contains(r.Files[2].Text, "0A1B") {
		t.Fatalf("the Mac's key stayed: %q", r.Files[2].Text)
	}
	if len(r.Log) > maxLog || !strings.HasPrefix(r.Log, "time=") || strings.Contains(r.Log, home) {
		t.Fatalf("the log's end: %d bytes, %q…", len(r.Log), r.Log[:40])
	}
	f := FeedbackWithDiagnostics(dir, "Heya", "  配对页一直转圈  \n", false, "")
	if f.Kind != "feedback" || f.Message != "  配对页一直转圈  \n" || f.Log != "" || f.OS == "" {
		t.Fatalf("feedback without diagnostics: %+v", f)
	}
	if f := FeedbackWithDiagnostics(dir, "Heya", "x", true, ""); f.Log != r.Log {
		t.Fatal("feedback with diagnostics has not the log's end")
	}
}

func TestClipCutsBetweenRunes(t *testing.T) {
	s := strings.Repeat("崩", 100) // 300 bytes
	got := clip(s, 100)
	if len(got) > 100 || !strings.HasSuffix(got, "… (cut)\n") || !strings.HasPrefix(got, "崩") || strings.ContainsRune(got, '�') {
		t.Fatalf("%q", got)
	}
	if clip("short", 100) != "short" {
		t.Fatal("a short string changed")
	}
}

// TestSendPostsTheReportAndTellsWhyNot: the report as JSON; the relay's
// refusals as the errors the words come from; a redirect is not followed.
func TestSendPostsTheReportAndTellsWhyNot(t *testing.T) {
	var got Report
	var followed bool
	code := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			followed = true
			return
		}
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("%s %s", r.Method, r.Header.Get("Content-Type"))
		}
		body, _ := io.ReadAll(r.Body)
		json.Unmarshal(body, &got)
		if code == http.StatusFound {
			http.Redirect(w, r, "/elsewhere", code)
			return
		}
		w.WriteHeader(code)
		io.WriteString(w, "why\n")
	}))
	defer srv.Close()
	want := Report{Kind: "feedback", App: "Heya", Message: "hi"}
	if err := Send(context.Background(), srv.URL+"/v1/reports", want); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("sent %+v: %v", got, err)
	}
	for c, want := range map[int]error{429: ErrTooMany, 503: ErrBusy, 502: ErrOffline, 404: ErrOffline, 405: ErrOffline, 400: ErrRejected, 413: ErrRejected, http.StatusFound: ErrRejected} {
		code = c
		if err := Send(context.Background(), srv.URL+"/v1/reports", want0()); !errors.Is(err, want) || strings.Contains(err.Error(), "why") {
			t.Errorf("%d: %v", c, err)
		}
	}
	if followed {
		t.Fatal("a redirect was followed")
	}
	srv.Close()
	if err := Send(context.Background(), srv.URL+"/v1/reports", want0()); !errors.Is(err, ErrOffline) {
		t.Fatalf("closed: %v", err)
	}
	big := Report{Kind: "feedback", App: "Heya", Message: strings.Repeat("x", 3<<20)}
	if err := Send(context.Background(), "http://127.0.0.1:1/v1/reports", big); !errors.Is(err, ErrRejected) {
		t.Fatalf("too big: %v", err)
	}
}

// TestSendFirstGoesOnOnlyPastARelayThatIsNotThere: a relay that cannot
// be reached, or takes no reports, has the next tried; one that refused or
// is busy answers for all; the first that takes the report is the last asked.
func TestSendFirstGoesOnOnlyPastARelayThatIsNotThere(t *testing.T) {
	relay := func(code int, hits *int) string {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			*hits++
			w.WriteHeader(code)
		}))
		t.Cleanup(srv.Close)
		return srv.URL + "/v1/reports"
	}
	const gone = "http://127.0.0.1:1/v1/reports"
	for _, tt := range []struct {
		name   string
		first  int // 0: cannot be reached
		second int
		want   error
		asked  int // of the second
	}{
		{"taken at once", 200, 200, nil, 0},
		{"unreachable", 0, 200, nil, 1},
		{"server error", 502, 200, nil, 1},
		{"no reports there, 404", 404, 200, nil, 1},
		{"no reports there, 405", 405, 200, nil, 1},
		{"refused", 400, 200, ErrRejected, 0},
		{"too many", 429, 200, ErrTooMany, 0},
		{"busy", 503, 200, ErrBusy, 0},
		{"both away", 0, 502, ErrOffline, 1},
		{"none take reports: tried again later", 404, 404, ErrOffline, 1},
		{"away, then no reports there", 0, 405, ErrOffline, 1},
		{"away, then refused", 0, 413, ErrRejected, 1},
	} {
		var one, two int
		urls := []string{gone, relay(tt.second, &two)}
		if tt.first != 0 {
			urls[0] = relay(tt.first, &one)
		}
		err := SendFirst(context.Background(), urls, want0())
		if (tt.want == nil) != (err == nil) || !errors.Is(err, tt.want) || two != tt.asked {
			t.Errorf("%s: %v, the second asked %d times", tt.name, err, two)
		}
	}
	if err := SendFirst(context.Background(), nil, want0()); !errors.Is(err, ErrOffline) {
		t.Errorf("nowhere: %v", err)
	}
	// Given up on: the next is not tried.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var hits int
	if err := SendFirst(ctx, []string{gone, relay(200, &hits)}, want0()); err == nil || hits != 0 {
		t.Errorf("cancelled: %v, asked %d times", err, hits)
	}
}

func want0() Report { return Report{Kind: "feedback", App: "Heya", Message: "hi"} }

// TestHeyaCodesAreTheOnesHeyaTellsApart: every code of heya's that Heya's
// code compares (x.Code == "…", code(err) == "…", or a switch on either)
// is in heyaCodes, so a report keeps it after the status.
func TestHeyaCodesAreTheOnesHeyaTellsApart(t *testing.T) {
	compared := map[string]bool{}
	isCode := func(e ast.Expr) bool {
		switch e := e.(type) {
		case *ast.SelectorExpr:
			return e.Sel.Name == "Code"
		case *ast.CallExpr:
			f, ok := e.Fun.(*ast.Ident)
			return ok && f.Name == "code"
		}
		return false
	}
	literal := func(e ast.Expr) (string, bool) {
		lit, ok := e.(*ast.BasicLit)
		if !ok || lit.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(lit.Value)
		return s, err == nil && s != ""
	}
	fset := token.NewFileSet()
	err := filepath.WalkDir(filepath.Join("..", ".."), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case "report", "resources", "scripts", "docs", ".agents":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.BinaryExpr:
				if n.Op == token.EQL || n.Op == token.NEQ {
					for _, pair := range [][2]ast.Expr{{n.X, n.Y}, {n.Y, n.X}} {
						if code, ok := literal(pair[1]); ok && isCode(pair[0]) {
							compared[code] = true
						}
					}
				}
			case *ast.SwitchStmt:
				if n.Tag != nil && isCode(n.Tag) {
					for _, clause := range n.Body.List {
						for _, e := range clause.(*ast.CaseClause).List {
							if code, ok := literal(e); ok {
								compared[code] = true
							}
						}
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(compared) < 20 {
		t.Fatalf("found only %v", compared)
	}
	for code := range compared {
		if !heyaCodes[code] {
			t.Errorf("%q, which Heya tells apart, is not in heyaCodes", code)
		}
	}
}
