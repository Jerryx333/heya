package ai.heya.android.engine

internal object TaskDecodeLog {
    fun report(issue: TaskDecodeIssue) {
        android.util.Log.w("HeyaTasks", issue.safeMessage())
    }
}
