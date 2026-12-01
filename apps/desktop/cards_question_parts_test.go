package main

import "testing"

// TestQuestionParts: a long question is a heading line, then each line on
// its own, a list's items together ( 细节普查: the stop card).
func TestQuestionParts(t *testing.T) {
	heading, rest := questionParts("停下了。\n这条：「改」\n动过的：\n- Edit a\n- Bash b\n不确定的：\n- 最后一个\n恢复时间未知。")
	if heading != "停下了。" {
		t.Fatalf("heading %q", heading)
	}
	want := "这条：「改」\n\n动过的：\n\n- Edit a\n- Bash b\n\n不确定的：\n\n- 最后一个\n\n恢复时间未知。"
	if rest != want {
		t.Fatalf("rest %q, want %q", rest, want)
	}
	code := "跑这个：\n```\nnpm test\nnpm run build\n```"
	if _, r := questionParts("要跑吗？\n" + code); r != code {
		t.Fatalf("a code block changed: %q", r)
	}
	table := "| a | b |\n|---|---|\n| 1 | 2 |"
	if _, r := questionParts("看表：\n" + table); r != table {
		t.Fatalf("a table changed: %q", r)
	}
	if _, r := questionParts("改了：\n- 一\n  接着一\n- 二"); r != "- 一\n  接着一\n- 二" {
		t.Fatalf("an item's next line was cut off: %q", r)
	}
	for _, kept := range []string{"~~~\nnpm test\nnpm run build\n~~~", "a | b\n--- | ---\n1 | 2"} {
		if _, r := questionParts("看：\n" + kept); r != kept {
			t.Fatalf("changed: %q", r)
		}
	}
	if h, r := questionParts("发吗？"); h != "发吗？" || r != "" {
		t.Fatalf("one line: %q %q", h, r)
	}
}
