//go:build !windows

package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
)

type windowsSetup struct{}

func (a *App) beginWindowsSetup(context.Context) bool               { return false }
func (a *App) windowsSetupView(*ui.Context, appstate.Snapshot) bool { return false }

func (a *App) windowsPairConnected(context.Context, appstate.Snapshot) {}
