// Package legacybrand holds the desktop's one-time rename compatibility.
package legacybrand

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Environment maps retired variable names before the desktop or host reads configuration.
func Environment() {
	used := false
	for _, entry := range os.Environ() {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || !strings.HasPrefix(name, "PAL_") {
			continue
		}
		next := "HEYA_" + strings.TrimPrefix(name, "PAL_")
		if _, exists := os.LookupEnv(next); !exists {
			if err := os.Setenv(next, stateHome(next, value)); err != nil {
				fmt.Fprintln(os.Stderr, "无法迁移旧环境变量") // l10n:content 启动时的标准错误，不进界面
				continue
			}
			used = true
		}
		_ = os.Unsetenv(name)
	}
	if used {
		fmt.Fprintln(os.Stderr, "旧环境变量已弃用，请改用对应的 HEYA_* 环境变量。") // l10n:content 启动时的标准错误，不进界面
	}
}

func stateHome(name, value string) string {
	if name != "HEYA_HOME" {
		return value
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return value
	}
	old, next := filepath.Join(home, ".pal"), filepath.Join(home, ".heya")
	if runtime.GOOS == "windows" {
		local := os.Getenv("LOCALAPPDATA")
		if local == "" {
			local = filepath.Join(home, "AppData", "Local")
		}
		old, next = filepath.Join(local, "Heya", "pal"), filepath.Join(local, "Heya", "heya")
		if strings.EqualFold(old, value) {
			return next
		}
	}
	if old == value {
		return next
	}
	return value
}
