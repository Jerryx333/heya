package english

// The steps of the sentence being typed and the bar one part per sentence
//, as the iPhone's EnglishStepBox, EnglishQuestion.boxes/fills. The
// steps are read out and decide the split card; no longer drawn as boxes
//.

type BoxKind int

const (
	BoxWord BoxKind = iota
	BoxPhrase
	BoxSentence
	BoxFirstHalf
	BoxSecondHalf
)

type BoxState int

const (
	BoxDone BoxState = iota
	BoxNow
	BoxAhead
)

// StepBox is one screen of the sentence.
type StepBox struct {
	Kind  BoxKind
	State BoxState
}

func (b StepBox) Name() string {
	switch b.Kind {
	case BoxWord:
		return t().BoxWord
	case BoxPhrase:
		return t().BoxPhrase
	case BoxFirstHalf:
		return t().BoxFirstHalf
	case BoxSecondHalf:
		return t().BoxSecondHalf
	}
	return t().BoxSentence
}

func (q Question) BoxKind() BoxKind {
	switch {
	case q.SentenceStep() && q.Half == 1:
		return BoxFirstHalf
	case q.SentenceStep() && q.Half == 2:
		return BoxSecondHalf
	case q.SentenceStep():
		return BoxSentence
	case q.Step.Kind == "word":
		return BoxWord
	}
	return BoxPhrase
}

// Boxes are the screens of the sentence the one at index belongs to; once
// that screen is typed right (settled) it is done.
func Boxes(qs []Question, index int, settled bool) []StepBox {
	if index < 0 || index >= len(qs) {
		return nil
	}
	var out []StepBox
	for i, q := range qs {
		if q.Sentence != qs[index].Sentence {
			continue
		}
		state := BoxAhead
		if i < index || (i == index && settled) {
			state = BoxDone
		} else if i == index {
			state = BoxNow
		}
		out = append(out, StepBox{Kind: q.BoxKind(), State: state})
	}
	return out
}

// Fills is the bar, one part per sentence: 1 for a sentence done, the share
// of its screens done for the one being typed, 0 ahead.
func Fills(qs []Question, index int, settled bool) []float32 {
	n := 0
	for _, q := range qs {
		n = max(n, q.Sentence+1)
	}
	total, done := make([]int, n), make([]int, n)
	for i, q := range qs {
		total[q.Sentence]++
		if i < index || (i == index && settled) {
			done[q.Sentence]++
		}
	}
	out := make([]float32, n)
	for s := range out {
		if total[s] > 0 {
			out[s] = float32(done[s]) / float32(total[s])
		}
	}
	return out
}

// Boxes and Fills of the screen being typed.
func (m *Model) Boxes() []StepBox { return Boxes(m.Questions, m.Index, m.Settled) }
func (m *Model) Fills() []float32 { return Fills(m.Questions, m.Index, m.Settled) }
