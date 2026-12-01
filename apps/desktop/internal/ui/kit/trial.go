package kit

import (
	"time"

	"heya/apps/desktop/locales"
)

// TrialRemaining formats a positive trial duration in hours or days.
func TrialRemaining(left time.Duration) string {
	const day = 24 * time.Hour
	if left >= day {
		return locales.CloudTrialDays(int((left-1)/day) + 1)
	}
	return locales.CloudTrialHours(int((left-1)/time.Hour) + 1)
}
