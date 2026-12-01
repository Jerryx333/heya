package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The check-up: Settings' Feedback page runs it
// first, item by item in the main flow, and says how to fix what failed.
// 试答一句 asks the Agent for one word, on a button of its own because it
// spends tokens. Help → 体检… opens the same area, and a task heya gave up on
// because its Agent exited at once offers it under that report.
//
// POST /api/doctor is heya's; here the checks are only drawn, their buttons
// worked. What is sent is report.CleanDiagnostics' rebuild, never the reply
// as it came: the dialog shows exactly the file the friend sends.

// openDoctor opens Settings on Feedback, at the check-up, and runs it anew.
func (a *App) openDoctor() {
	a.uiUpdate(func() {
		a.settingsTab = a.doctorTab()
		a.selectSettings()
	})
	a.showSettingsWindow()
	a.runDoctor(false)
}

// doctorTab is where the check-up lives since: 体检和反馈 in both
// builds, one page.
func (a *App) doctorTab() string { return tabFeedback }

// runDoctor runs the check-up off the UI thread; answer is 试答一句.
func (a *App) runDoctor(answer bool) {
	if a.doctorBusy || a.doctorAnswerBusy {
		return
	}
	if answer {
		a.doctorAnswerBusy, a.doctorAnswerErr = true, ""
	} else {
		a.doctorBusy, a.doctorErr = true, ""
	}
	ctx := a.context()
	a.run(func() {
		rep, err := a.callDoctor(ctx, answer)
		a.uiUpdate(func() {
			if answer {
				a.doctorAnswerBusy = false
			} else {
				a.doctorBusy = false
			}
			if err != nil {
				if answer {
					a.doctorAnswerErr = doctorTrouble(err)
				} else {
					a.doctorErr = doctorTrouble(err)
				}
				return
			}
			a.doctorRan = true
			a.doctorAt, a.doctorChecks = rep.At, rep.Checks
		})
		a.stateChanged()
	})
}

func (a *App) callDoctor(ctx context.Context, answer bool) (heyaapi.DoctorReport, error) {
	if a.doctorCall != nil {
		return a.doctorCall(ctx, answer)
	}
	return a.state.Doctor(ctx, answer)
}

// doctorTrouble is why the check-up did not run, for the person reading it.
func doctorTrouble(err error) string {
	return deferredText("doctorFailed", map[string]any{"detail": err.Error()})
}

// doctorActionButton is the fix heya named (去登录, 打开权限设置, 重新安装,
// 打开 Agent 设置, 打开任务页, 打开终端看看), shown only where the check has
// something to fix and heya named one of those six actions.
func (a *App) doctorActionButton(c *ui.Context, check heyaapi.DoctorCheck) {
	action := strings.TrimSpace(check.Action)
	label, ok := doctorActionLabel(action)
	if !ok {
		return
	}
	if kit.OutlineButton(c, label).Clicked() {
		a.doctorAction(check, action)
	}
}

// doctorActionLabel is the button's words for the action heya named. The seven
// are matched exactly; any other value is no button at all.
func doctorActionLabel(action string) (string, bool) {
	switch strings.TrimSpace(action) {
	case "login":
		return locales.DoctorActionLogin(), true
	case "account":
		return locales.DoctorActionAccount(), true
	case "privacy":
		return locales.DoctorActionPrivacy(), true
	case "reinstall":
		return locales.DoctorActionReinstall(), true
	case "settings":
		return locales.DoctorActionSettings(), true
	case "tasks":
		return locales.DoctorActionTasks(), true
	case "terminal":
		return locales.DoctorActionTerminal(), true
	}
	return "", false
}

func (a *App) doctorAction(check heyaapi.DoctorCheck, action string) {
	switch strings.TrimSpace(action) {
	case "login":
		a.openDoctorLogin(check)
	case "account":
		// Heya's account lives on Settings → 设备, not at an Agent's sign-in.
		a.openDoctorSettings(tabDevices)
	case "privacy":
		a.openDoctorSettings(tabPermissions)
	case "reinstall":
		a.openDoctorReinstall(check)
	case "settings":
		a.openDoctorSettings(tabAIs)
	case "tasks":
		a.openDoctorTasks(doctorTaskID(check))
	case "terminal":
		a.openDoctorTerminal(check)
	}
}

// openDoctorTerminal runs the Agent's own start, the exact command heya says a
// Task starts, so the friend sees what it reports. A check without a
// command (the background service, herdr-core) opens a plain Terminal.
func (a *App) openDoctorTerminal(check heyaapi.DoctorCheck) {
	command, _ := check.Data["launch"].(string)
	if strings.TrimSpace(command) != "" {
		dir, _ := check.Data["launchCwd"].(string)
		if dir == "" {
			dir, _ = os.UserHomeDir()
		}
		if err := openInTerminal(command, "heya", dir); err != nil {
			a.log.Warn("doctor terminal", "err", err)
		}
		return
	}
	if err := mygo.Shell.OpenPath("/System/Applications/Utilities/Terminal.app"); err != nil {
		a.log.Warn("doctor terminal", "err", err)
	}
}

// doctorTaskID is the Task a checkup asked to open; 0 when heya named none.
func doctorTaskID(check heyaapi.DoctorCheck) int64 {
	switch value := check.Data["taskId"].(type) {
	case float64:
		if value > 0 && value == float64(int64(value)) {
			return int64(value)
		}
	case int64:
		if value > 0 {
			return value
		}
	case json.Number:
		if n, err := strconv.ParseInt(string(value), 10, 64); err == nil && n > 0 {
			return n
		}
	}
	return 0
}

// openDoctorSettings opens Heya's Settings on tab, as openDoctor opens
// Feedback.
func (a *App) openDoctorSettings(tab string) {
	a.uiUpdate(func() { a.settingsTab = tab; a.selectSettings() })
	a.showSettingsWindow()
}

// openDoctorTasks brings the main window back and chooses the Task heya named
//, else Needs you's first row, the one heya says needs the owner.
func (a *App) openDoctorTasks(id int64) {
	a.openMain()
	a.uiUpdate(func() {
		snapshot := a.state.Snapshot()
		if id > 0 {
			for _, task := range snapshot.Tasks {
				if task.ID == id {
					a.navChoose(snapshot, taskSel(id))
					return
				}
			}
		}
		a.selectFirstNeed(snapshot)
	})
	a.stateChanged()
}

// selectFirstNeed chooses the first row of Needs you, if it has one.
func (a *App) selectFirstNeed(s appstate.Snapshot) {
	if order := a.askOrder(s); len(order) > 0 {
		a.navChoose(s, order[0])
	}
}

// doctorAgent is the agent a check speaks of, from heya's data alone:
// the words of a result are shown to the person reading it and never parsed.
func doctorAgent(check heyaapi.DoctorCheck) string {
	text, _ := check.Data["agent"].(string)
	switch agent := strings.ToLower(strings.TrimSpace(text)); agent {
	case "claude", "agy":
		return agent
	}
	return "codex"
}

// doctorLoginCommand is the Agent's own sign-in, the flow 's notice
// offers a task: claude auth login or codex login.
func doctorLoginCommand(check heyaapi.DoctorCheck) string {
	switch doctorAgent(check) {
	case "claude":
		return "claude auth login"
	case "agy":
		return "agy"
	}
	return "codex login"
}

// openDoctorLogin opens the Agent's own sign-in in Terminal.
func (a *App) openDoctorLogin(check heyaapi.DoctorCheck) {
	if doctorAgent(check) == "agy" {
		ctx := a.context()
		a.run(func() {
			if err := openLocalAgyLogin(ctx); err != nil {
				a.log.Warn("doctor login", "err", err)
			}
		})
		return
	}
	home, _ := os.UserHomeDir()
	if err := openInTerminal(doctorLoginCommand(check), "heya", home); err != nil {
		a.log.Warn("doctor login", "err", err)
	}
}

// doctorInstallTool is the program a reinstall check is about, installed the
// way the first-run guide installs it.
func doctorInstallTool(check heyaapi.DoctorCheck) firstrun.Tool {
	switch {
	case check.ID == "herdr":
		return firstrun.HerdrCore
	case doctorAgent(check) == "agy":
		return firstrun.AgyCLI
	case doctorAgent(check) == "claude":
		return firstrun.ClaudeCode
	}
	return firstrun.CodexCLI
}

// doctorInstallCommand is the installer line the guide runs.
func doctorInstallCommand(tool firstrun.Tool) string {
	return "curl -fsSL " + tool.Script + " | " + filepath.Base(tool.Shell)
}

// openDoctorReinstall opens Terminal with the installer line, said and not
// run: once Heya is set up there is no guide to go back to.
func (a *App) openDoctorReinstall(check heyaapi.DoctorCheck) {
	tool := doctorInstallTool(check)
	home, _ := os.UserHomeDir()
	command := "printf '%s\\n%s\\n' " + shellQuote(locales.DoctorReinstallRun(tool.Shown())) + " " + shellQuote(doctorInstallCommand(tool)) + "; exec ${SHELL:-/bin/zsh} -l"
	if err := openInTerminalScript(terminalScript(command, "heya", home, locales.DoctorReinstallNote()), "heya", home); err != nil {
		a.log.Warn("doctor reinstall", "err", err)
	}
}

// startExitButtons offers 体检 and 发送反馈 under heya's give-up of an Agent
// that exits as soon as it starts, while it is the task's latest and the task
// is open, as screenButton does. heya's structured `startExit` mark decides,
// never the notice's words.
func (a *App) startExitButtons(c *ui.Context, id int64, entry heyaapi.TaskTimelineEntry) {
	if entry.Kind != "report" || !entry.StartExit {
		return
	}
	detail := a.state.Snapshot().Task
	if detail == nil || detail.Task.ID != id || !taskActive(detail.Task.Status) || !latestReport(detail.Timeline, entry) {
		return
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(2, 0, 0, 0).Children(func() {
		if kit.PrimaryButton(c, locales.DoctorTaskCheck()).Clicked() {
			a.openDoctor()
		}
		if a.reports != "" && kit.OutlineButton(c, locales.DoctorTaskFeedback()).Clicked() {
			// Already in the main window: open the dialog over this page,
			// without openFeedback's trip through the window.
			a.showFeedback()
			a.stateChanged()
		}
	})
}
