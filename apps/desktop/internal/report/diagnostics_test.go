package report

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func doctorSample(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "test", "fixtures", "heya-doctor-sample.json"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// TestCleanDiagnosticsKeepsTheRealKeys: the shared sample is heya's real
// output shape; every key the checkup actually writes survives, and nothing it
// does not (launch, launchCwd, titles, details) does.
func TestCleanDiagnosticsKeepsTheRealKeys(t *testing.T) {
	cleaned, err := CleanDiagnostics(doctorSample(t), "/Users/me")
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		At         string           `json:"at"`
		Version    string           `json:"version"`
		AppVersion string           `json:"appVersion"`
		Checks     []map[string]any `json:"checks"`
	}
	if err := json.Unmarshal([]byte(cleaned), &got); err != nil {
		t.Fatal(err)
	}
	// version is the engine heya's; appVersion is the App the friend sees.
	if got.At != "2023-11-14T22:13:20.000Z" || got.Version != "0.1.0" || got.AppVersion != "0.3.25" || len(got.Checks) != 10 {
		t.Fatalf("%+v", got)
	}
	byID := map[string]map[string]any{}
	for _, check := range got.Checks {
		if check["id"] == nil || check["status"] == nil || len(check) > 3 {
			t.Fatalf("check %+v", check)
		}
		data, _ := check["data"].(map[string]any)
		byID[check["id"].(string)] = data
	}
	want := map[string][]string{
		"daemon":      {"launchAgent"},
		"herdr":       {"path", "version"},
		"account":     {"daysSinceContact"},
		"agent-cli":   {"whence", "version", "recordedVersion", "minVersion", "agent"},
		"agent-login": {"signedIn", "agent", "version"},
		"agent-start": {"exit_code", "reason", "screen"},
		"tasks-stuck": {"queued", "stuck", "errored", "exitsLastHour", "lastExitCode", "taskId"},
		"permissions": {"read", "denied"},
	}
	for id, keys := range want {
		data := byID[id]
		if len(data) != len(keys) {
			t.Fatalf("%s data %+v, want %v", id, data, keys)
		}
		for _, key := range keys {
			if _, ok := data[key]; !ok {
				t.Fatalf("%s lost %s: %+v", id, key, data)
			}
		}
	}
	if _, ok := byID["agent-start"]["launch"]; ok {
		t.Fatalf("launch is not in the whitelist: %+v", byID["agent-start"])
	}
	if _, ok := byID["agent-start"]["launchCwd"]; ok {
		t.Fatalf("launchCwd is not in the whitelist: %+v", byID["agent-start"])
	}
	screen, _ := byID["agent-start"]["screen"].([]any)
	if len(screen) != 5 || screen[0] != "<user>@<host> demo" {
		t.Fatalf("screen %+v", screen)
	}
	for _, unwanted := range []string{`"title"`, `"detail"`, `"fix"`, "/Users/me", "example-users-MacBook-Pro"} {
		if strings.Contains(cleaned, unwanted) {
			t.Fatalf("kept %q:\n%s", unwanted, cleaned)
		}
	}
}

// TestCleanDiagnosticsKeepsOnlyTheWhitelist: a check-up carrying an
// email, the home folder, an extra key and a number for at comes out with each
// check's id, status and whitelisted data alone; the secret is masked.
func TestCleanDiagnosticsKeepsOnlyTheWhitelist(t *testing.T) {
	home := "/Users/jane"
	host, _ := os.Hostname()
	input := `{
	  "at": 1763000000000,
	  "version": "0.3.25",
	  "appVersion": "0.3.25",
	  "appBuild": "123",
	  "machine": "jane’s MacBook",
	  "email": "jane@example.com",
	  "checks": [
	    {"id":"daemon","status":"ok","title":"后台在跑","detail":"jane@example.com","fix":"run it","extra":"x",
	     "data":{"launchAgent":"loaded","pid":912,"note":"token=ghp_abcdefghijk","cwd":"/Users/jane/code"}},
	    {"id":"agent-start","status":"fail","title":"Agent 一启动就退出","detail":"jane@example.com","fix":"comment set --",
	     "data":{"exit_code":0,"signal":"SIGTERM","reason":"empty_screen","queued":2,"exitsLastHour":5,"lastExitCode":2,"taskId":7,
	       "whence":["/Users/jane/.local/bin/codex","codex is a shell function","/opt/homebrew/bin/codex"],
	       "version":"1.2.3","recordedVersion":"nope","minVersion":"0.1.0","agent":"codex",
	       "screen":["\u001b[31m/Users/jane $ jane jane@example.com token=abcdef sk-1234567890abcdef ghp_abcdefghijklmn\u001b[0m","short"]}},
	    {"id":"network","status":"skip","title":"跳过","data":{"screen":["not kept"]}},
	    {"id":"bad id","status":"ok","data":{"exit_code":1}},
	    {"id":"agent-login","status":"surely","data":{"exit_code":1}}
	  ]
	}`
	cleaned, err := CleanDiagnostics([]byte(input), home)
	if err != nil {
		t.Fatal(err)
	}
	for _, unwanted := range []string{"jane@example.com", "jane’s MacBook", "ghp_abcdefghijk", "sk-1234567890abcdef", "/Users/jane", "\u001b", "pid", host} {
		if unwanted != "" && strings.Contains(cleaned, unwanted) {
			t.Fatalf("kept %q:\n%s", unwanted, cleaned)
		}
	}
	var got struct {
		At         any              `json:"at"`
		Version    string           `json:"version"`
		AppVersion string           `json:"appVersion"`
		Checks     []map[string]any `json:"checks"`
	}
	if err := json.Unmarshal([]byte(cleaned), &got); err != nil {
		t.Fatal(err)
	}
	if got.At != nil || got.Version != "0.3.25" || got.AppVersion != "0.3.25" || len(got.Checks) != 3 {
		t.Fatalf("%+v", got)
	}
	if strings.Contains(cleaned, "appBuild") {
		t.Fatalf("kept a key outside the whitelist:\n%s", cleaned)
	}
	if len(got.Checks[0]) != 3 {
		t.Fatalf("daemon %+v", got.Checks[0])
	}
	if data, _ := got.Checks[0]["data"].(map[string]any); len(data) != 1 || data["launchAgent"] != "loaded" {
		t.Fatalf("daemon data %+v", got.Checks[0]["data"])
	}
	start := got.Checks[1]
	if len(start) != 3 || start["id"] != "agent-start" {
		t.Fatalf("start %+v", start)
	}
	data, _ := start["data"].(map[string]any)
	for key, want := range map[string]any{
		"exit_code": float64(0), "signal": "SIGTERM", "reason": "empty_screen",
		"queued": float64(2), "exitsLastHour": float64(5), "lastExitCode": float64(2), "taskId": float64(7),
		"version": "1.2.3", "minVersion": "0.1.0", "agent": "codex",
	} {
		if data[key] != want {
			t.Fatalf("data[%s] = %#v, want %#v", key, data[key], want)
		}
	}
	for _, key := range []string{"screen", "whence"} {
		if _, ok := data[key]; !ok {
			t.Fatalf("data lost %s: %+v", key, data)
		}
	}
	if _, ok := data["recordedVersion"]; ok {
		t.Fatalf("a version that is not one stayed: %+v", data)
	}
	paths, _ := data["whence"].([]any)
	if len(paths) != 2 || paths[0] != "~/.local/bin/codex" || paths[1] != "/opt/homebrew/bin/codex" {
		t.Fatalf("whence %+v", paths)
	}
	// The first row filled the terminal's width, so the next row is its rest.
	screen, _ := data["screen"].([]any)
	if len(screen) != 1 {
		t.Fatalf("screen %+v", screen)
	}
	line := screen[0].(string)
	if strings.Contains(line, "jane") || !strings.Contains(line, "<user>") || !strings.Contains(line, "~ $") {
		t.Fatalf("screen line %q", line)
	}
	if !strings.Contains(line, "<email>") || !strings.Contains(line, "token=<secret>") || !strings.Contains(line, "<secret>") {
		t.Fatalf("secrets %q", line)
	}
	if len([]rune(line)) > 160 {
		t.Fatalf("line is %d characters", len([]rune(line)))
	}
}

// TestDiagnosticsMaskShapes: Bearer after a key, underscore-prefixed
// names, JSON, JWTs, long hex and a token a terminal wrapped across two rows.
func TestDiagnosticsMaskShapes(t *testing.T) {
	host, _ := os.Hostname()
	screen := []string{
		"ANTHROPIC_AUTH_TOKEN=abc123def456",
		"access_token=zzz999yyy888",
		"authorization: Bearer abcdefgh1234ijkl",
		`"token": "jsonvalue123"`,
		"jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3j",
		"hex 0123456789abcdef0123456789abcdef",
		"state janeway",
		host + " prompt",
		// A terminal wrapped this Bearer token at 80 columns; the row is exactly that wide.
		"Authorization: Bearer 1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV",
		"WXYZabcdefghijklmnopqrstuvwxyz",
	}
	input, _ := json.Marshal(map[string]any{
		"at": "2023-11-14T22:13:20.000Z",
		"checks": []any{map[string]any{
			"id": "agent-start", "status": "fail",
			"data": map[string]any{"screen": screen},
		}},
	})
	cleaned, err := CleanDiagnostics(input, "/Users/jane")
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Checks []struct {
			Data struct {
				Screen []string `json:"screen"`
			} `json:"data"`
		} `json:"checks"`
	}
	if err := json.Unmarshal([]byte(cleaned), &got); err != nil {
		t.Fatal(err)
	}
	lines := got.Checks[0].Data.Screen
	joined := strings.Join(lines, "\n")
	for _, secret := range []string{"abc123def456", "zzz999yyy888", "abcdefgh1234ijkl", "jsonvalue123", "eyJhbGciOiJIUzI1NiJ9", "0123456789abcdef0123456789abcdef", "1234567890abcdefghijklmnopqrstuvwxyz"} {
		if strings.Contains(joined, secret) {
			t.Fatalf("kept %q:\n%s", secret, joined)
		}
	}
	if !strings.Contains(joined, "token=<secret>") || !strings.Contains(joined, `"token": "<secret>"`) || !strings.Contains(joined, "<host> prompt") {
		t.Fatalf("masked screen:\n%s", joined)
	}
	if !strings.Contains(joined, "state janeway") {
		t.Fatalf("the user name was replaced inside a word:\n%s", joined)
	}
	// The wrapped token was joined before masking: its two rows are one line.
	if strings.Contains(joined, "abcdefghijklmnopqrstuvwxyz") || !strings.Contains(joined, "Bearer <secret>") {
		t.Fatalf("wrapped token:\n%s", joined)
	}
}

// TestCleanDiagnosticsKeepsTwentyLinesAndCutsThem: the screen keeps its last
// twenty lines, each cut to 160 characters.
func TestCleanDiagnosticsKeepsTwentyLinesAndCutsThem(t *testing.T) {
	lines := make([]string, 0, 30)
	for i := 0; i < 30; i++ {
		lines = append(lines, strings.Repeat(string(rune('a'+i%26)), 60))
	}
	input, _ := json.Marshal(map[string]any{
		"checks": []any{map[string]any{
			"id": "agent-start", "status": "fail",
			"data": map[string]any{"screen": lines},
		}},
	})
	cleaned, err := CleanDiagnostics(input, "")
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Checks []struct {
			Data struct {
				Screen []string `json:"screen"`
			} `json:"data"`
		} `json:"checks"`
	}
	if err := json.Unmarshal([]byte(cleaned), &got); err != nil {
		t.Fatal(err)
	}
	screen := got.Checks[0].Data.Screen
	if len(screen) != 20 {
		t.Fatalf("%d lines", len(screen))
	}
	for _, line := range screen {
		if len([]rune(line)) != 60 {
			t.Fatalf("line %d characters", len([]rune(line)))
		}
	}
}

// TestCleanDiagnosticsRejectsWhatIsNotJSON: a file that is not one JSON
// object is not sent.
func TestCleanDiagnosticsRejectsWhatIsNotJSON(t *testing.T) {
	for _, input := range []string{`not json`, `{"checks":[]} {"checks":[]}`} {
		if _, err := CleanDiagnostics([]byte(input), ""); err == nil {
			t.Fatalf("took %q", input)
		}
	}
}
