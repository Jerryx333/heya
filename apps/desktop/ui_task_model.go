package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// The new task's own model and tier (「我现在想用 claude fable 5.2
// 就没法选」): a Model chip next to the Seat chip lists the models the
// seat's tool offers, as the seats page does, and the pick goes with this task
// only (POST /api/tasks model/effort); the seat keeps its own. Since
// the models sit in the Seat chip's own menu: two chips read as two models.

// taskModelPick is a model and tier picked for one seat; it counts only while
// the task goes with that seat.
type taskModelPick struct{ seat, model, effort string }

// modelSeat is the seat the new task runs on, with the models it can be
// picked on: the one chosen, or for Default the Main chat's (heya leads with
// it). Every seat that leads lists all its models and tiers (// 「每个座位都支持选择座位的所有模型和强度」): DeepSeek's and a local one too.
func (a *App) modelSeat(snapshot appstate.Snapshot) (heyaapi.Seat, bool) {
	name := a.taskSeat(snapshot)
	if name == "" && snapshot.MainSeat != nil && !aiPaused(snapshot, snapshot.MainSeat.Seat) {
		name = snapshot.MainSeat.Seat
	}
	for _, seat := range leadSeats(snapshot.Seats) {
		if seat.Name == name {
			return seat, len(taskModelOptions(snapshot, seat)) > 0
		}
	}
	return heyaapi.Seat{}, false
}

// taskModelOptions are the models the seat's menu lists. One with no tiers
// is listed only on a seat with none (a local one): POST /api/tasks cannot ask
// for no tier, so on a seat with a tier it would run on that one, which it
// may not take (codex-sol 评审).
func taskModelOptions(snapshot appstate.Snapshot, seat heyaapi.Seat) []heyaapi.ModelOption {
	var options []heyaapi.ModelOption
	for _, option := range seatModelOptions(snapshot.SeatModels, seat) {
		if len(option.Efforts) > 0 || deref(seat.Effort) == "" {
			options = append(options, option)
		}
	}
	return options
}

// taskModel is the model and tier the new task asks for, nothing when it
// runs on its seat's own: a pick for another seat, or for a model the seat
// no longer offers, does not count.
func (a *App) taskModel(snapshot appstate.Snapshot) (seat heyaapi.Seat, model, effort string, ok bool) {
	seat, ok = a.modelSeat(snapshot)
	if !ok || a.newModel.seat != seat.Name || a.newModel.model == "" {
		return seat, "", "", false
	}
	for _, option := range taskModelOptions(snapshot, seat) {
		if option.ID == a.newModel.model {
			model, effort = option.ID, effortFor(option, a.newModel.effort)
			return seat, model, effort, model != deref(seat.Model) || effort != deref(seat.Effort)
		}
	}
	return seat, "", "", false
}

// withTaskModel puts the picked model on the request; Default then names the
// Main chat's seat, since heya leads a task that names a model but no seat
// with none (withMainSeat).
// It says the pick, to keep for the next task.
func (a *App) withTaskModel(snapshot appstate.Snapshot, request *heyaapi.CreateTaskRequest) taskModelPick {
	seat, model, effort, ok := a.taskModel(snapshot)
	if !ok {
		return taskModelPick{}
	}
	request.Seat, request.Model, request.Effort = seat.Name, model, effort
	return taskModelPick{seat.Name, model, effort}
}

// The Seat chip starts on the seat the last task went with, Default
// included, also after a restart (老板 「默认用上次用过的 seat
// default，就不用每次我自己选」); the Model chip on the model picked with it.

// defaultSeatFile is ~/.config/heya/seat, next to the theme: the seat on the
// first line, then the model picked, if any: the seat it is for (Default's is
// the Main chat's), the model and the tier.
func defaultSeatFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "seat")
}

// loadSeat puts the Seat and Model chips back on the last task's; none saved is Default.
func (a *App) loadSeat() {
	if a.seatFile == "" {
		return
	}
	data, err := os.ReadFile(a.seatFile)
	if err != nil {
		return
	}
	lines := append(strings.Split(string(data), "\n"), "", "", "")
	for i := range lines {
		lines[i] = strings.TrimSpace(lines[i])
	}
	a.newSeat, a.newModel = lines[0], taskModelPick{}
	if lines[1] != "" && lines[2] != "" {
		a.newModel = taskModelPick{lines[1], lines[2], lines[3]}
	}
}

// saveSeat keeps the seat a task went with, and the model picked, for the
// next start; a failed save only means the next start shows Default.
func (a *App) saveSeat(seat string, pick taskModelPick) {
	a.newSeat, a.newModel = seat, pick
	if a.seatFile == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.seatFile), 0o700); err != nil {
		return
	}
	text := seat + "\n"
	if pick.model != "" {
		text += pick.seat + "\n" + pick.model + "\n" + pick.effort + "\n"
	}
	tmp := a.seatFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(text), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.seatFile); err != nil {
		_ = os.Remove(tmp)
	}
}
