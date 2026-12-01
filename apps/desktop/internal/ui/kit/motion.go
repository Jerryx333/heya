package kit

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// Shared, lightly damped release; the press itself never overshoots.
var ControlSpring = ui.Animation{Spring: ui.SpringOptions{Mass: 1, Stiffness: 260, Damping: 20}}

func PressFeedback(c *ui.Context, button ui.Element) ui.Element {
	scale, animation := float32(1), ControlSpring
	if button.Pressed() && !c.Preferences().ReduceMotion {
		scale = 0.97
		animation = ui.Animation{Duration: 100 * time.Millisecond, Ease: ui.EaseOut}
	}
	return button.AnimatePose(ui.Pose{Scale: scale}, animation)
}
