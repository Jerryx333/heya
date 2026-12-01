package english

import "fmt"

// stepTexts are the words of where a round is and how a sentence is cut
//, as the iPhone's.
type stepTexts struct {
	PageStep      func(at, n int) string
	PageStepLabel func(sentence, sentences, step, steps int, kind string) string
	BoxWord       string
	BoxPhrase     string
	BoxSentence   string
	BoxFirstHalf  string
	BoxSecondHalf string
	SplitHelp     string
	SplitHelpOK   string
}

var stepZh = stepTexts{
	PageStep: func(at, n int) string { return fmt.Sprintf("这句第 %d/%d 步", at, n) }, // l10n:content 功能模块词条
	PageStepLabel: func(sentence, sentences, step, steps int, kind string) string {
		return fmt.Sprintf("第 %d 句，共 %d 句；这句第 %d 步，共 %d 步，现在打%s", sentence, sentences, step, steps, kind) // l10n:content 功能模块词条
	},
	BoxWord: "单词", BoxPhrase: "短语", BoxSentence: "整句", BoxFirstHalf: "前半句", BoxSecondHalf: "后半句", // l10n:content 功能模块词条
	SplitHelp:   "每句拆成几步来练：先打句里的单词，再打短语，最后打整句。顶上「这句第几步」是现在练到哪一步。", // l10n:content 功能模块词条
	SplitHelpOK: "知道了",                                            // l10n:content 功能模块词条
}

var stepEn = stepTexts{
	PageStep: func(at, n int) string { return fmt.Sprintf("Step %d/%d", at, n) }, // l10n:content 功能模块词条
	PageStepLabel: func(sentence, sentences, step, steps int, kind string) string {
		return fmt.Sprintf("Sentence %d of %d; step %d of %d, %s", sentence, sentences, step, steps, kind) // l10n:content 功能模块词条
	},
	BoxWord: "Word", BoxPhrase: "Phrase", BoxSentence: "Sentence", BoxFirstHalf: "1st half", BoxSecondHalf: "2nd half", // l10n:content 功能模块词条
	SplitHelp:   "Each sentence comes in steps: its words first, then its phrases, then the whole sentence. “Step” at the top says which one you are on.", // l10n:content 功能模块词条
	SplitHelpOK: "Got it",                                                                                                                                 // l10n:content 功能模块词条
}
