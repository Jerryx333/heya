package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// computerChip is New task's 电脑: Auto lets heya hand the
// task to the idlest computer; the Mac heya runs on, or another of the
// account's, keeps it there, and a start that one cannot take fails saying
// why. The list is Settings → 设备's (GET /api/computers), read while the
// page is drawn; with no other computer there is nothing to pick, no chip.
func (a *App) computerChip(c *ui.Context, snapshot appstate.Snapshot) {
	if a.taskOptions != nil {
		a.exactComputerChip(c, snapshot)
		return
	}
	v := &a.computers
	wait := computersEvery - a.now().Sub(v.askedAt)
	if v.askedAt.IsZero() || wait <= 0 {
		a.refreshComputers()
		wait = computersEvery
	}
	c.After(max(wait, time.Second))
	peers := peerComputers(v.list)
	if len(peers) == 0 && a.newComputer == "" {
		return
	}
	host := a.hostName()
	// A model only this Mac runs keeps the task here.
	stay := a.seatHereOnly(snapshot)
	pick := a.taskComputer()
	menuField(c, kit.IconComputer, locales.TasksOptionComputer(), computerLabel(pick, host, a.newComputerName, peers), false, &a.computerMenu, locales.TasksComputerTip(), func() {
		if menuItem(c, locales.TasksComputerAuto(), locales.TasksComputerAutoNote(), false, pick == "") {
			a.newComputer, a.computerMenu = "", false
		}
		hostNote := ""
		if v.self != "" {
			hostNote = locales.TasksComputerHost()
		}
		if menuItem(c, host, hostNote, false, pick == "local") {
			a.newComputer, a.computerMenu = "local", false
		}
		menuRule(c)
		for _, peer := range peers {
			if stay {
				menuItemOff(c, peer.Name, locales.TasksComputerModelHere())
				continue
			}
			if menuItem(c, peer.Name, computerNote(peer), false, pick == peer.ID) {
				a.newComputer, a.newComputerName, a.computerMenu = peer.ID, peer.Name, false
			}
		}
	})
}

// hostName is this Mac as New task's 电脑 names it.
func (a *App) hostName() string {
	if a.computers.self != "" {
		return a.computers.self
	}
	return locales.TasksComputerHost()
}

// taskComputer is the computer the new task asks for: the pick as made, even
// when that computer has gone from the list since. heya then refuses the start
// saying so; turning it into Auto would hand the task to another computer
// unasked (codex-sol review).
func (a *App) taskComputer() string { return a.newComputer }

// peerComputers are the ones heya can hand a task to (mode "peer").
func peerComputers(list []heyaapi.Computer) []heyaapi.Computer {
	var peers []heyaapi.Computer
	for _, computer := range list {
		if computer.Mode == "peer" {
			peers = append(peers, computer)
		}
	}
	return peers
}

// computerLabel is what the chip says: Auto, the host, or the computer picked
// (by the name it had when picked, if it has gone from the list since).
func computerLabel(pick, host, picked string, peers []heyaapi.Computer) string {
	switch pick {
	case "":
		return locales.TasksComputerAuto()
	case "local":
		return host
	}
	for _, peer := range peers {
		if peer.ID == pick {
			return peer.Name
		}
	}
	return picked
}

// computerNote says why one may not take a task: offline, or every slot taken.
func computerNote(computer heyaapi.Computer) string {
	if computer.Reading == nil {
		return locales.TasksComputerOffline()
	}
	if status := computer.Reading.Status; status.Capacity != nil && status.Running >= *status.Capacity {
		return locales.TasksComputerFull()
	}
	return ""
}
