package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// CREATE_NO_WINDOW prevents console children of the GUI Host allocating a terminal.
const createNoWindow = 0x08000000

func runSessionCommand(root string, args []string) error {
	found, err := locate(root, checkPath)
	if err != nil {
		return err
	}
	entry := found.Bootstrap
	childArgs := args
	if args[0] == "agent-hook" {
		entry = filepath.Join(found.Directory, "engine", "heya", "src", "agent", "hook-cli.ts")
		childArgs = args[1:]
	} else if len(args) != 2 {
		return fmt.Errorf("expected one %s argument", args[0])
	}
	if err := checkPath(entry, false); err != nil {
		return err
	}
	cmd := exec.Command(found.Node, append([]string{entry}, childArgs...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	for _, value := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(value), "NODE_") {
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, "HEYA_HOME="+found.HeyaHome)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	return cmd.Run()
}
