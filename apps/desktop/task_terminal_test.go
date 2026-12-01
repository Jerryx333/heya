package main

import (
	"os"
	"os/exec"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

func TestAttachCommand(t *testing.T) {
	str := func(s string) *string { return &s }
	local := heyaapi.TaskTerminal{State: "live", Terminal: "heya-task-281-6f5aee9f77", Host: "ExampleMacBook-Pro",
		Attach: &heyaapi.TaskTerminalAttach{Session: "heya", Bin: str("/Users/example/.local/bin/herdr-core")}}
	if got, why := attachCommand(local, "ExampleMacBook-Pro"); why != "" || got != "exec env HC_SESSION=heya /Users/example/.local/bin/herdr-core attach heya-task-281-6f5aee9f77" {
		t.Fatalf("local: %q %q", got, why)
	}
	if _, why := attachCommand(local, "example-userdeMacBook-Pro"); why == "" {
		t.Fatal("Heya on another Mac than heya must be view only")
	}
	remote := local
	remote.Machine = str("example-mac-b")
	remote.Attach = &heyaapi.TaskTerminalAttach{Session: "heyar", Bin: str("/Users/example/.local/bin/herdr-core"), SSH: str("example-mac-b")}
	if got, why := attachCommand(remote, "ExampleMacBook-Pro"); why != "" || got != "exec /usr/bin/ssh -t example-mac-b 'HC_SESSION=heyar /Users/example/.local/bin/herdr-core attach heya-task-281-6f5aee9f77'" {
		t.Fatalf("remote: %q %q", got, why)
	}
	gone := remote
	gone.Attach = &heyaapi.TaskTerminalAttach{Session: "heyar"}
	if _, why := attachCommand(gone, "ExampleMacBook-Pro"); why == "" {
		t.Fatal("unregistered machine must be view only")
	}
	for _, bad := range []heyaapi.TaskTerminal{
		{State: "live", Terminal: "x; rm -rf ~", Host: "h", Attach: local.Attach},
		{State: "live", Terminal: "heya-task-1-a", Host: "h", Attach: &heyaapi.TaskTerminalAttach{Session: "heya", Bin: str("/bin/x'y")}},
		{State: "live", Terminal: "heya-task-1-a", Host: "h", Machine: str("m"), Attach: &heyaapi.TaskTerminalAttach{Session: "heyar", Bin: str("/b"), SSH: str("-oProxyCommand=x")}},
		{State: "live", Terminal: "heya-task-1-a", Host: "h"},
	} {
		if got, why := attachCommand(bad, "h"); why == "" {
			t.Fatalf("accepted %+v: %q", bad, got)
		}
	}
}

func TestAttachScript(t *testing.T) {
	dir := t.TempDir() + "/老板's dir"
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	got := attachScript("exec true", "heya-task-1-a", dir)
	if !strings.Contains(got, "cd '"+strings.ReplaceAll(dir, "'", `'\''`)+"' && printf") || !strings.Contains(got, "%E8%80%81%E6%9D%BF%27s%20dir") {
		t.Fatalf("dir: %s", got)
	}
	out, err := exec.Command("/bin/zsh", "-n", "-c", got).CombinedOutput()
	if err != nil {
		t.Fatalf("zsh -n: %v %s", err, out)
	}
	if got := attachScript("exec true", "heya-task-1-a", dir+"/gone"); strings.Contains(got, "cd ") {
		t.Fatalf("missing dir must not cd: %s", got)
	}
}
