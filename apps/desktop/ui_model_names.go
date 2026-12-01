package main

import (
	"regexp"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
)

// Model and seat names as rows and chips show them. Moved out of
// ui_tasks.go to keep it under its line baseline.

// modelEffort is a model's name and its tier, as "Opus 5.5 · high".
func modelEffort(model, effort *string, seat string) string {
	name := modelName(model, seat)
	if effort != nil && *effort != "" {
		name += " · " + effortLabel(*effort)
	}
	return name
}

// modelName is a model ID as people say it: claude-opus-5-5 is Opus 5.5,
// gpt-6.1-sol is GPT-6.1-Sol. Anything else is said by its seat.
func modelName(model *string, seat string) string {
	if model == nil {
		return seat
	}
	id := strings.ToLower(strings.TrimSpace(*model))
	if m := claudeModel.FindStringSubmatch(id); m != nil {
		name := strings.ToUpper(m[1][:1]) + m[1][1:]
		if m[2] != "" {
			name += " " + m[2]
			if m[3] != "" {
				name += "." + m[3]
			}
		}
		return name
	}
	if rest, ok := strings.CutPrefix(id, "gpt-"); ok && rest != "" {
		parts := strings.Split(rest, "-")
		for i, part := range parts {
			if part[0] >= 'a' && part[0] <= 'z' {
				parts[i] = strings.ToUpper(part[:1]) + part[1:]
			}
		}
		return "GPT-" + strings.Join(parts, "-")
	}
	return seat
}

// claudeModel is a Claude model ID or the alias for the latest of a family.
var claudeModel = regexp.MustCompile(`^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?$`)

func seatLabel(seat heyaapi.Seat) string {
	if strings.TrimSpace(seat.Label) != "" {
		return accountName(seat.Label) // the default account names in the language shown
	}
	return seat.Name
}

// seatModelLabel is a seat said model first, without the tool that runs it,
// for a model with no tidy name: "Claude Code · 家里那台的本地模型 · Qwen3.6
// Heretic" is "Qwen3.6 Heretic · 家里那台的本地模型" (: the tool's name
// in front read as Claude, and a cut-off row lost the model).
func seatModelLabel(seat heyaapi.Seat) string {
	parts := strings.Split(seatLabel(seat), " · ")
	if len(parts) < 3 {
		return seatLabel(seat)
	}
	return parts[len(parts)-1] + " · " + strings.Join(parts[1:len(parts)-1], " · ")
}


// seatShortEffort is a seat's short name and its tier, as "Opus · low", for
// the Dispatch chip and menu, where two seats on one model share a name.
func seatShortEffort(seat heyaapi.Seat) string {
	name := seatShort(seat)
	if seat.Effort != nil && *seat.Effort != "" {
		name += " · " + effortLabel(*seat.Effort)
	}
	return name
}
