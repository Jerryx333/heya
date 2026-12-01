// Package english is the English typing practice, the Mac's take on
// the iPhone's Features/English: lesson sentences typed from their Chinese,
// words, then phrases, then the whole sentence, one slot per word as example.invalid
// and julebu do. Its data is english-learn's
// service on this Mac (serve.py, docs/heya-api.md there), through heya.
package english

import (
	"encoding/json"
	"strings"
	"unicode"
)

// Token is one word's slot as the service hands it out: the word as
// written, its American IPA, and its Chinese when the sentence has it as a
// word step.
type Token struct {
	Text string `json:"text"`
	IPA  string `json:"ipa"`
	Zh   string `json:"zh"`
	// Punct is what follows the word in the sentence (",", "?"), shown after
	// its slot and never typed.
	Punct string `json:"punct"`
}

// Step is one thing to type: a word, a phrase, the sentence or half of it,
// its Chinese and its slots' tokens.
type Step struct {
	Text   string  `json:"text"`
	Kind   string  `json:"kind"`
	Zh     string  `json:"zh"`
	Tokens []Token `json:"tokens"`
}

// Item is one of lesson sentences in the standard wording, its Chinese, and
// its words and phrases from small to large; since  a sentence over 12
// words also in two halves, each with its Chinese, typed one screen at a time.
type Item struct {
	ID       string  `json:"id"`
	Text     string  `json:"text"`
	Zh       string  `json:"zh"`
	Original string  `json:"original"` // original wording, when it differs
	Word     string  `json:"word"`
	WordZh   string  `json:"wordZh"`
	Steps    []Step  `json:"steps"`
	Tokens   []Token `json:"tokens"`
	Halves   []Step  `json:"halves"`
	Memory   *Memory `json:"memory"` // 这句怎么记, on the sentences it's made for
}

// Mode is how much of each sentence a round types (example.invalid's 难度): every
// step, the phrases only, the sentence alone.
type Mode string

const (
	ModeWord     Mode = "word"
	ModeMixed    Mode = "mixed"
	ModeSentence Mode = "sentence"
	ModeCustom   Mode = "custom"
)

// Modes are the levels the entry card offers.
var Modes = []Mode{ModeWord, ModeMixed, ModeSentence, ModeCustom}

func (m Mode) Title() string {
	return map[Mode]string{ModeWord: t().TypingWord, ModeMixed: t().TypingMixed, ModeSentence: t().TypingSentence, ModeCustom: t().TypingCustom}[m]
}

func (m Mode) Line() string {
	return map[Mode]string{ModeWord: t().TypingWordHelp, ModeMixed: t().TypingMixedHelp,
		ModeSentence: t().TypingSentenceHelp, ModeCustom: t().TypingCustomHelp}[m]
}

func typable(steps []Step) []Step {
	var out []Step
	for _, s := range steps {
		if len(Words(s.Text)) > 0 {
			out = append(out, s)
		}
	}
	return out
}

// SentenceParts is the whole sentence as one screen, or its two halves.
func (it Item) SentenceParts() []Step {
	if h := typable(it.Halves); len(h) == 2 {
		for i := range h {
			h[i].Kind = "sentence"
		}
		return h
	}
	return []Step{{Text: it.Text, Kind: "sentence", Zh: it.Zh, Tokens: it.Tokens}}
}

// StagesFor is what a level types of it, the sentence (or its halves) last.
func (it Item) StagesFor(mode Mode, custom ...StageChoice) []Step {
	choice := StageChoice{Word: mode == ModeWord, Phrase: mode != ModeSentence, Sentence: true}
	if mode == ModeCustom && len(custom) > 0 {
		choice = custom[0].valid()
	}
	var out []Step
	for _, step := range typable(it.Steps) {
		if step.Kind == "word" && choice.Word || step.Kind == "phrase" && choice.Phrase {
			out = append(out, step)
		}
	}
	if choice.Sentence {
		out = append(out, it.SentenceParts()...)
	}
	return out
}

// Question is one screen of a round: a step, where it sits in its sentence
// and in the round.
type Question struct {
	Item     Item
	Sentence int // which sentence of the round, from 0
	Step     Step
	Position int // which screen of its sentence, from 1
	Count    int
	Half     int // 1 or 2 for a long sentence's halves, else 0
}

// Last is its sentence's last screen: done, the sentence is noted.
func (q Question) Last() bool { return q.Position == q.Count }

func (q Question) SentenceStep() bool { return q.Step.Kind == "sentence" }

// Shown are the slots' words as written: the tokens when they match the
// slots, else from the text.
func (q Question) Shown() []string {
	if len(q.Step.Tokens) == len(Words(q.Step.Text)) && len(q.Step.Tokens) > 0 {
		out := make([]string, len(q.Step.Tokens))
		for i, t := range q.Step.Tokens {
			out[i] = t.Text
		}
		return out
	}
	return Shown(q.Step.Text)
}

// Token is slot i's token, when the tokens match the slots.
func (q Question) Token(i int) (Token, bool) {
	if len(q.Step.Tokens) == len(Words(q.Step.Text)) && i >= 0 && i < len(q.Step.Tokens) {
		return q.Step.Tokens[i], true
	}
	return Token{}, false
}

// Round is a round's screens: each sentence's stages for the mode, in order.
func Round(items []Item, mode Mode, custom ...StageChoice) []Question {
	var out []Question
	for n, it := range items {
		stages := it.StagesFor(mode, custom...)
		halves := len(typable(it.Halves)) == 2
		half := 0
		for i, s := range stages {
			h := 0
			if halves && s.Kind == "sentence" {
				half++
				h = half
			}
			out = append(out, Question{Item: it, Sentence: n, Step: s, Position: i + 1, Count: len(stages), Half: h})
		}
	}
	return out
}

// Today is what was typed today, the phone and this page together.
type Today struct {
	Typed   int `json:"typed"`
	Seconds int `json:"seconds"`
	Streak  int `json:"streak"`
}

// Pack is a course pack imported on the Mac (GET /api/packs).
type Pack struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Count    int    `json:"count"`
	Position int    `json:"position"`
	Studied  int    `json:"studied"`
}

// Batch is GET /api/practice's answer.
type Batch struct {
	Version int    `json:"version"`
	Items   []Item `json:"items"`
	Today   *Today `json:"today"`
}

// Session is where a round stopped (GET /api/session), on the iPhone or here.
type Session struct {
	Mode  Mode     `json:"mode"`
	IDs   []string `json:"ids"`
	Index int      `json:"index"`
}

// knownVersion is the answer format this Heya reads; newer asks for an update.
const knownVersion = 1

func decodeBatch(data []byte) (Batch, error) {
	var b Batch
	err := json.Unmarshal(data, &b)
	return b, err
}

// Normalize is the answer spelling: lower case, letters and digits, plus
// apostrophes directly between them. Other punctuation (including hyphens)
// is ignored. All supported apostrophe forms become a straight quote.
func Normalize(word string) string {
	chars := []rune(strings.ToLower(word))
	var b strings.Builder
	for i, r := range chars {
		if isApostrophe(r) {
			if i > 0 && i+1 < len(chars) && wordChar(chars[i-1]) && wordChar(chars[i+1]) {
				b.WriteByte('\'')
			}
		} else if wordChar(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isApostrophe(r rune) bool { return strings.ContainsRune("'’‘‛′＇ʼ", r) }
func wordChar(r rune) bool     { return !isApostrophe(r) && (unicode.IsLetter(r) || unicode.IsDigit(r)) }

// comparisonAnswer omits apostrophes only when the input omits all of them.
// Shared by correctness, fullness and the third-failure letter comparison.
func comparisonAnswer(input, answer string) string {
	if !strings.Contains(input, "'") {
		return strings.ReplaceAll(answer, "'", "")
	}
	return answer
}

func wordRight(input, answer string) bool { return input == comparisonAnswer(input, answer) }

// wordFull is a slot with nothing left to type: every letter and digit of the
// word is in (apostrophes may be left out, any of them), or it holds as many
// characters as the word has. A full slot takes no more keys.
func wordFull(input, answer string) bool {
	return runes(input)-strings.Count(input, "'") >= runes(answer)-strings.Count(answer, "'") || runes(input) >= runes(answer)
}

// Words are the sentence's words to type, one per slot.
func Words(text string) []string {
	var out []string
	for _, piece := range strings.Fields(text) {
		if w := Normalize(piece); w != "" {
			out = append(out, w)
		}
	}
	return out
}

// Shown are the words as the sentence writes them ("Don't", "OK"), for the
// answer card, the right screen and the screen reader.
func Shown(text string) []string {
	edge := func(r rune) bool { return !wordChar(r) }
	var out []string
	for _, piece := range strings.Fields(text) {
		if Normalize(piece) != "" {
			out = append(out, strings.TrimFunc(piece, edge))
		}
	}
	return out
}

// Slots is typing as example.invalid does, the same as the iPhone's EnglishSlots
// (,  replacing 's
// word-at-a-time check): one underlined slot per word, typed in place. A slot
// full to its word's length (excluding apostrophes when omitted) isn't checked;
// the cursor just goes on. Apostrophes may be omitted, never misplaced. The moment
// every word is right the screen is done; once nothing is left to type (or on
// return, or space on the last word) the whole screen is checked, the wrong
// words marked and the cursor on the first of them. A key on a wrong word
// empties it first. From the third failed check the page shows the right
// spelling (ShowsAnswer).
type Slots struct {
	Answer []string
	Inputs []string
	Active int
	Wrong  map[int]bool
	Fails  int // times this screen was checked and wasn't right
	// wentOn: the cursor just went on by itself, so a space typed after the
	// word is that word's end, not a skip (example.invalid skips a second slot there).
	wentOn bool
}

func NewSlots(text string) Slots {
	answer := Words(text)
	return Slots{Answer: answer, Inputs: make([]string, len(answer)), Wrong: map[int]bool{}}
}

// Done is every word typed and right.
func (s *Slots) Done() bool {
	for i := range s.Answer {
		if !wordRight(s.Inputs[i], s.Answer[i]) {
			return false
		}
	}
	return true
}

// ShowsAnswer is example.invalid's 错 3 次给提示: the wrong words compared letter by
// letter and the right spelling under them.
func (s *Slots) ShowsAnswer() bool { return s.Fails >= 3 }

func (s *Slots) usable() bool { return !s.Done() && s.Active >= 0 && s.Active < len(s.Answer) }

func runes(w string) int { return len([]rune(w)) }

// Type accepts letters, digits and apostrophes; quote forms become straight.
func (s *Slots) Type(r rune) {
	if !s.usable() {
		return
	}
	key := Normalize(string(r))
	if isApostrophe(r) {
		key = "'"
	}
	if key == "" {
		return
	}
	s.wentOn = false
	if s.Wrong[s.Active] {
		delete(s.Wrong, s.Active)
		s.Inputs[s.Active] = ""
	}
	// A word typed without its apostrophe is full too: a key there would only spoil it.
	if wordFull(s.Inputs[s.Active], s.Answer[s.Active]) {
		return
	}
	s.Inputs[s.Active] += key
	if s.Done() {
		copy(s.Inputs, s.Answer) // Reveal the full spelling only once the whole screen is right.
		return
	}
	if !wordFull(s.Inputs[s.Active], s.Answer[s.Active]) {
		return
	}
	if next, ok := s.nextToType(); ok {
		s.Active, s.wentOn = next, true
	} else {
		s.check()
	}
}

// Space goes on to the next word, unchecked; on the last word the screen is
// checked as it stands.
func (s *Slots) Space() {
	if !s.usable() {
		return
	}
	if s.wentOn {
		s.wentOn = false
		return
	}
	if s.Active+1 < len(s.Answer) {
		s.Active++
	} else {
		s.check()
	}
}

// Submit is return: the screen checked as it stands.
func (s *Slots) Submit() {
	if s.Done() {
		return
	}
	s.wentOn = false
	s.check()
}

// Delete takes back a letter (a wrong word stops being marked); on an empty
// slot, goes back a word.
func (s *Slots) Delete() {
	if !s.usable() {
		return
	}
	s.wentOn = false
	if in := []rune(s.Inputs[s.Active]); len(in) > 0 {
		s.Inputs[s.Active] = string(in[:len(in)-1])
		delete(s.Wrong, s.Active)
	} else if s.Active > 0 {
		s.Active--
	}
}

// Select puts the cursor on a slot, as a click on it does.
func (s *Slots) Select(i int) {
	if !s.Done() && i >= 0 && i < len(s.Answer) {
		s.Active, s.wentOn = i, false
	}
}

// nextToType is the next slot still to type after this one (not full, or
// marked wrong), else the first such before it. example.invalid goes to i+1 whatever
// it holds, which with no return key on the phone could leave the cursor on a
// full word and the screen never checked.
func (s *Slots) nextToType() (int, bool) {
	n := len(s.Answer)
	for k := 1; k < n; k++ {
		i := (s.Active + k) % n
		if !wordFull(s.Inputs[i], s.Answer[i]) || s.Wrong[i] {
			return i, true
		}
	}
	return 0, false
}

// check is the whole screen checked: right is done; otherwise the wrong words
// marked and the cursor on the first.
func (s *Slots) check() {
	if s.Done() {
		copy(s.Inputs, s.Answer)
	}
	s.Wrong = map[int]bool{}
	first := -1
	for i := range s.Answer {
		if !wordRight(s.Inputs[i], s.Answer[i]) {
			s.Wrong[i] = true
			if first < 0 {
				first = i
			}
		}
	}
	if first >= 0 {
		s.Fails++
		s.Active = first
	}
}
