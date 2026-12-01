package research

import (
	"heya/apps/desktop/internal/heyaapi"
	"reflect"
	"testing"
)

func researchFixture() []heyaapi.ResearchReport {
	return []heyaapi.ResearchReport{
		{Slug: "multi-machine-agents", Title: "多台机器", Question: "空闲的座位"},
		{Slug: "ecc", Title: "ECC"},
	}
}
func TestResearchMatches(t *testing.T) {
	reports := researchFixture()
	for query, want := range map[string][]string{"": {"multi-machine-agents", "ecc"}, "  ": {"multi-machine-agents", "ecc"}, "ECC": {"ecc"},
		"空闲 机器": {"multi-machine-agents"}, "machine": {"multi-machine-agents"}, "ecc 机器": nil} {
		var got []string
		for _, report := range researchMatches(reports, query) {
			got = append(got, report.Slug)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%q: %v", query, got)
		}
	}
}
