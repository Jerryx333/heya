package appstate

import (
	"errors"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// describeTaskCreate names the field a new task's 400 complains about.
func describeTaskCreate(err error) string {
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 400 {
		switch failure.Code {
		case "title":
			return locales.ActionTitleInvalid()
		case "prompt":
			return locales.ActionPromptInvalid()
		case "cwd":
			return locales.ActionFolderInvalid()
		case "cwd-private":
			return locales.ActionFolderPrivate()
		case "seat":
			return locales.ActionSeatMissing()
		case "seat-lead":
			return locales.ActionSeatCannotLead()
		case "seat-kind-conflict":
			return locales.ActionSeatKindConflict()
		case "allow":
			return locales.ActionDispatchInvalid()
		case "model":
			return locales.ActionModelInvalid()
		case "effort":
			return locales.ActionEffortInvalid()
		case "computer":
			return locales.ActionComputerGone()
		case "computer-off":
			return locales.ActionComputerOff()
		case "computer-offline":
			return locales.ActionComputerOffline()
		case "computer-full":
			return locales.ActionComputerFull()
		case "computer-agent":
			return locales.ActionComputerAgent()
		case "computer-repo":
			return locales.ActionComputerRepo()
		case "computer-dir":
			return locales.ActionComputerDir()
		case "computer-key":
			return locales.ActionComputerKey()
		case "computer-busy":
			return locales.ActionComputerBusy()
		case "computer-files":
			return locales.ActionComputerFiles()
		case "computer-lock":
			return locales.ActionComputerLock()
		case "machine-account":
			return locales.ActionComputerAccount()
		case "seat-disabled":
			return locales.ActionSeatPaused()
		case "metered-consent":
			return locales.ActionTaskMetered()
		case "unsupported-kind":
			return locales.TasksComputerModelHere()
		}
		// An exact task's refusals are the task-options cells' whys (model-device.md 「和表里 why 同一套码」):
		// the same words the menu greys a cell out with.
		if cellWhys[failure.Code] {
			return locales.TaskOptionsWhy(strings.ReplaceAll(failure.Code, "-", "_"))
		}
	}
	return describe(err)
}

// The cell whys taskOptionsWhy has words for (locales zh-Hans.json) that the cases above do not already say.
var cellWhys = map[string]bool{"computer-old": true, "model-missing": true, "effort-unsupported": true, "seat-private": true, "lock-maker": true}
