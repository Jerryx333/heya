package main

import "heya/apps/desktop/internal/wininstall"

type activation = wininstall.Activation
type installation = wininstall.Installation

const trialAttempts = wininstall.TrialAttempts

var (
	deviceName      = wininstall.DeviceName
	validVersion    = wininstall.ValidVersion
	parseActivation = wininstall.ParseActivation
	readSmallFile   = wininstall.ReadSmallFile
	locate          = wininstall.Locate
	locateVersion   = wininstall.LocateVersion
)
