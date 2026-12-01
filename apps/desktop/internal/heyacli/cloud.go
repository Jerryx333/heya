package heyacli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"heya/apps/desktop/locales"
	"runtime"
	"strings"
	"time"
)

// CloudStatus is what `heya app cloud status --json` says of this Mac's heya
// in the Heya cloud account.
type CloudStatus struct {
	Joined  bool     `json:"joined"`
	Account string   `json:"account"`
	Device  string   `json:"device"`
	Revoked bool     `json:"revoked"`
	Nodes   []string `json:"nodes"`
}

// RunCloud runs `heya app cloud <args>` and returns its standard output; on
// failure the error carries heya's last line on standard error. Tests
// replace it.
var RunCloud = func(ctx context.Context, args ...string) ([]byte, error) {
	engine, err := (Where{}).locate()
	if err != nil {
		return nil, locales.NewError("cloudCLILaunchFailed")
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	var input *strings.Reader
	if runtime.GOOS == "windows" && len(args) >= 2 && args[0] == "join" {
		input = strings.NewReader(args[1])
		args = append([]string{"join", "--code-stdin"}, args[2:]...)
	}
	cmd := exec.CommandContext(ctx, engine.Node, append([]string{engine.CLI(), "app", "cloud"}, args...)...)
	if input != nil {
		cmd.Stdin = input
	}
	configureCommand(cmd, engine)
	cmd.WaitDelay = 3 * time.Second
	var out bytes.Buffer
	stderr := &lastLine{}
	cmd.Stdout, cmd.Stderr = &out, stderr
	if err := cmd.Run(); err != nil {
		if line := stderr.summary(); line != "" {
			return nil, errors.New(line)
		}
		if errors.Is(err, exec.ErrNotFound) {
			return nil, locales.NewError("cloudCLILaunchFailed")
		}
		return nil, locales.NewError("cloudCLIExited", err)
	}
	return out.Bytes(), nil
}

// CloudState reads whether this Mac's heya is in a cloud account. A heya from
// before the cloud account has no such command: an error.
func CloudState(ctx context.Context) (CloudStatus, error) {
	out, err := RunCloud(ctx, "status", "--json")
	if err != nil {
		return CloudStatus{}, err
	}
	var s CloudStatus
	if err := json.Unmarshal(lastJSONLine(out), &s); err != nil {
		return CloudStatus{}, locales.NewError("cloudCLIInvalidResponse")
	}
	return s, nil
}

// CloudJoin brings this Mac's heya into the account with the one-time code
// Heya got from the node apis[0] (heya claims it there), trusting Heya's own
// key at once (design §1.1: only the key handed over on this Mac is active
// without the owner allowing it). apis are the nodes, "<origin>?node=<id>",
// in the order heya should use them.
func CloudJoin(ctx context.Context, code, trust string, apis []string, replace, account string) (CloudStatus, error) {
	if code == "" || trust == "" || len(apis) == 0 {
		return CloudStatus{}, locales.NewError("cloudCLIEnrollParameters")
	}
	args := []string{"join", code, "--trust", trust}
	if replace != "" {
		args = append(args, "--replace-device", replace, "--expect-account", account)
	}
	for _, api := range apis {
		args = append(args, "--api", api)
	}
	out, err := RunCloud(ctx, args...)
	if err != nil {
		return CloudStatus{}, err
	}
	var joined struct {
		Account string `json:"account"`
		Device  string `json:"device"`
	}
	if err := json.Unmarshal(lastJSONLine(out), &joined); err != nil || joined.Account == "" {
		return CloudStatus{}, locales.NewError("cloudCLIAccountMissing")
	}
	return CloudStatus{Joined: true, Account: joined.Account, Device: joined.Device}, nil
}

// lastJSONLine is the last line of out that looks like a JSON object.
func lastJSONLine(out []byte) []byte {
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); strings.HasPrefix(line, "{") {
			return []byte(line)
		}
	}
	return nil
}
