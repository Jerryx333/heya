package kit

// SkeletonShape is what a page will hold once read, so its stand-ins look
// like it.
type SkeletonShape int

const (
	// SkeletonTimeline: a report, the owner's bubble, a report (a task, the chat).
	SkeletonTimeline SkeletonShape = iota
	// SkeletonList: rows of a title and a shorter line (sessions, skills, AIs).
	SkeletonList
	// SkeletonDoc: a heading and paragraphs (Research, 要事).
	SkeletonDoc
)
