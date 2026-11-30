package english

import (
	"strings"
	"unicode"
)

// Memory is a sentence's 这句怎么记 card, made ahead by
// english-learn on this Mac: the sentence cut into blocks in English order,
// its Chinese in pieces each marked with its block (-1 for punctuation and
// what English has no word for; a block may come in two pieces, 我…更新了),
// and one to three notes on where English goes its own way, each on a block.
type Memory struct {
	Blocks []string     `json:"blocks"`
	Zh     []MemoryZh   `json:"zh"`
	Notes  []MemoryNote `json:"notes"`
}

type MemoryZh struct {
	Text  string `json:"text"`
	Block int    `json:"block"`
}

type MemoryNote struct {
	Block int    `json:"block"`
	Text  string `json:"text"`
}

// Valid is a card the page can draw for its sentence, as english-learn
// checks it: its blocks the sentence in order, its pieces the Chinese, every
// block in one or two pieces, one to three notes, each on a block.
func (mem *Memory) Valid(text, zh string) bool {
	if mem == nil || len(mem.Blocks) < 2 || len(mem.Zh) == 0 || len(mem.Notes) < 1 || len(mem.Notes) > 3 {
		return false
	}
	n := len(mem.Blocks)
	for _, b := range mem.Blocks {
		if strings.TrimSpace(b) == "" {
			return false
		}
	}
	if strings.Join(strings.Fields(strings.Join(mem.Blocks, " ")), " ") != strings.Join(strings.Fields(text), " ") {
		return false
	}
	var whole strings.Builder
	runs := make([]int, n)
	for i, z := range mem.Zh {
		if z.Block < -1 || z.Block >= n || z.Text == "" {
			return false
		}
		if z.Block >= 0 && (i == 0 || mem.Zh[i-1].Block != z.Block) {
			runs[z.Block]++
		}
		whole.WriteString(z.Text)
	}
	if whole.String() != zh {
		return false
	}
	for _, r := range runs {
		if r < 1 || r > 2 {
			return false
		}
	}
	for _, note := range mem.Notes {
		if note.Block < 0 || note.Block >= n || strings.TrimSpace(note.Text) == "" {
			return false
		}
	}
	return true
}

// BlockZh is a block's Chinese, its pieces joined with …: 「我…更新了」.
func (mem *Memory) BlockZh(b int) string {
	var parts []string
	for _, z := range mem.Zh {
		if z.Block == b {
			parts = append(parts, z.Text)
		}
	}
	return strings.Join(parts, "…")
}

// MemoryState is the card for the screen being typed: which blocks were typed
// on the sentence's screens before this one, every word of them (their
// English shows), and which this screen is in (circled, 正在打). On the
// sentence screen, blocks still require completed screens (including itself).
type MemoryState struct {
	Memory *Memory
	Typed  []bool
	Typing []bool
}

// TypedCount is how many blocks show their English.
func (s MemoryState) TypedCount() int {
	n := 0
	for _, t := range s.Typed {
		if t {
			n++
		}
	}
	return n
}

// Memory is the card for the screen being typed, or ok false: none made for
// this sentence yet (no card then). Blocks are matched by where their words
// stand in the sentence, not by the words alone, so a the or an it in two
// blocks is only ever the one's it is; only screens typed right
// count as typed, not those skipped.
func (m *Model) Memory() (MemoryState, bool) {
	q := m.Question()
	if q == nil || !q.Item.Memory.Valid(q.Item.Text, q.Item.Zh) {
		return MemoryState{}, false
	}
	mem := q.Item.Memory
	n := len(mem.Blocks)
	st := MemoryState{Memory: mem, Typed: make([]bool, n), Typing: make([]bool, n)}
	sentence := memoryWords(q.Item.Text)
	owner := make([]int, 0, len(sentence)) // the block of each word of the sentence
	for b, block := range mem.Blocks {
		for range memoryWords(block) {
			owner = append(owner, b)
		}
	}
	if len(owner) != len(sentence) {
		return MemoryState{}, false
	}
	covered := make([]bool, len(sentence))
	for i, other := range m.Questions {
		if other.Sentence == q.Sentence && other.Position <= q.Position && m.done[i] {
			at := memoryFind(sentence, memoryWords(other.Step.Text), covered)
			for k := range at {
				covered[k] = true
			}
		}
	}
	for b := range st.Typed {
		st.Typed[b] = true
	}
	for k, b := range owner {
		if !covered[k] {
			st.Typed[b] = false
		}
	}
	// Being typed: the block not yet typed with the most of this screen's words.
	shared, most := make([]int, n), 0
	for k := range memoryFind(sentence, memoryWords(q.Step.Text), covered) {
		if b := owner[k]; !st.Typed[b] {
			shared[b]++
			most = max(most, shared[b])
		}
	}
	for b := range mem.Blocks {
		st.Typing[b] = most > 0 && shared[b] == most
	}
	return st, true
}

// memoryFind is where a step's words stand in the sentence: the first run of
// them not all covered yet, else the first; none if they aren't there in a run.
func memoryFind(sentence, step []string, covered []bool) map[int]bool {
	var first map[int]bool
	for i := 0; len(step) > 0 && i+len(step) <= len(sentence); i++ {
		match, fresh := true, false
		for k, w := range step {
			match = match && sentence[i+k] == w
			fresh = fresh || !covered[i+k]
		}
		if !match {
			continue
		}
		at := map[int]bool{}
		for k := range step {
			at[i+k] = true
		}
		if fresh {
			return at
		}
		if first == nil {
			first = at
		}
	}
	return first
}

// memoryWords are a text's words, lower case, without the punctuation round them.
func memoryWords(text string) []string {
	return strings.FieldsFunc(strings.ToLower(strings.ReplaceAll(text, "’", "'")), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\''
	})
}
