package english

import (
	"heya/apps/desktop/internal/features"
	"strconv"
)

func describe(err error) string {
	switch features.FailureKind(err) {
	case "down":
		return t().ModelErrorDown
	case "timeout":
		return t().ModelErrorTimeout
	case "missing":
		return t().ModelErrorMissing
	case "unreachable":
		return t().ModelErrorUnreachable
	case "bad-answer":
		return t().ModelErrorBadAnswer
	case "api":
		code := features.Code(err)
		if code == "" {
			code = strconv.Itoa(features.Status(err))
		}
		return t().ModelErrorCode(code)
	default:
		return t().ModelErrorUnknown
	}
}
func (m *Model) saveError() string {
	if m.SaveError != "" {
		return t().ModelSaveFailed(describe(m.saveErr))
	}
	return ""
}
func (m *Model) circleSaveError() string {
	if m.CircleSaveError == "invalid" {
		return t().CircleNameInvalid
	}
	return t().CircleSaveFailed
}
func (m *Model) buildPollError() string {
	if m.BuildPollError == "packs" {
		return t().BuildPacksUnavailable
	}
	return t().BuildProgressUnavailable
}
func textsForStats(n, minutes, streak int) string {
	if streak > 0 {
		return t().CardsStatsStreak(n, minutes, streak)
	}
	return t().CardsStats(n, minutes)
}
func comboLabel(n int) string {
	switch {
	case n < 5:
		return t().PageGreat
	case n < 10:
		return t().PageAmazing
	case n < 20:
		return t().PageUnstoppable
	case n < 35:
		return t().PagePerfect
	default:
		return t().PageLegendary
	}
}
