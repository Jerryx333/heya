package main

import (
	"testing"

	"heya/apps/desktop/locales"
)

// TestGlue: a space between the sentence's words and a name goes when both
// sides are Chinese, stays beside Latin, and a name keeps its own spaces
// ( 细节普查).
func TestGlue(t *testing.T) {
	cases := []struct{ a, b, want string }{
		{"先用 ", "订阅 AI", "先用订阅 AI"},
		{"先用 ", "Claude", "先用 Claude"},
		{"订阅 AI", "，不行再用 ", "订阅 AI，不行再用 "},
		{"Use ", "Free AI", "Use Free AI"},
	}
	for _, c := range cases {
		if got := glue(c.a, c.b); got != c.want {
			t.Errorf("glue(%q, %q) = %q, want %q", c.a, c.b, got, c.want)
		}
	}
	say := func(names string) string { return "先用 " + names }
	if got := fillName(say, "我的 中转"); got != "先用我的 中转" {
		t.Errorf("fillName = %q: the name's own space must stay", got)
	}
}

// TestAccountNameInTheLanguageShown: the names Heya gives subscriptions are
// said in the language shown, an owner's own name as it is.
func TestAccountNameInTheLanguageShown(t *testing.T) {
	for _, name := range []string{"Claude 订阅", "Claude Subscription"} {
		if got := accountName(name); got != locales.AccountsClaude() {
			t.Errorf("%q → %q", name, got)
		}
	}
	if got := accountName("ChatGPT 订阅"); got != locales.AccountsChatGPT() {
		t.Errorf("ChatGPT → %q", got)
	}
	if got := accountName("我的中转"); got != "我的中转" {
		t.Errorf("own name → %q", got)
	}
	if got, want := accountName("ChatGPT 订阅 · ChatGPT Subscription"), locales.AccountsChatGPT(); got != want {
		t.Errorf("said twice → %q, want %q", got, want)
	}
	// Inside a longer name too: usage's 「ChatGPT 订阅 · 工作号」, a pick's label.
	if got, want := accountName("ChatGPT Subscription · 工作号"), locales.AccountsChatGPT()+" · 工作号"; got != want {
		t.Errorf("in a longer name → %q, want %q", got, want)
	}
}

// TestDispatchMainSeatAccountInLanguage: the main chat's line says a default
// account name in the language shown, as a task's does.
func TestDispatchMainSeatAccountInLanguage(t *testing.T) {
	if got := accountName("Claude Code · Claude Subscription · Opus 5.5"); got != "Claude Code · "+locales.AccountsClaude()+" · Opus 5.5" {
		t.Fatalf("%q", got)
	}
}
