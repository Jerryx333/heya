package ai.heya.android.engine

/** 来源与字段都是本地常量；诊断不持有服务端值或异常正文。 */
internal enum class TaskSource(val path: String) {
    GET("GET /api/tasks"), SSE("GET /api/events event:tasks"), CACHE("cache /api/tasks")
}
internal class TaskFieldException(val field: String) : IllegalArgumentException("Invalid task field")
internal data class TaskDecodeIssue(val source: TaskSource, val field: String, val exceptionType: String, val skipped: Int) {
    fun safeMessage() = "path=${source.path} field=$field type=$exceptionType skipped=$skipped"
}
internal data class DecodedTasks(val rows: List<Map<String, Any?>>, val skipped: Int)
internal object TaskSnapshots {
    fun decode(raw: Any?, source: TaskSource, report: (TaskDecodeIssue) -> Unit): DecodedTasks {
        if (raw !is List<*>) {
            report(TaskDecodeIssue(source, "tasks", "TaskFieldException", 0))
            throw TaskFieldException("tasks")
        }
        var skipped = 0
        val ids = mutableSetOf<Long>()
        val rows = raw.mapNotNull { item ->
            try {
                val row = try { item.obj() } catch (_: IllegalArgumentException) { throw TaskFieldException("tasks[]") }
                val task = BusinessCodec.task(row)
                if (!ids.add(task.id)) throw TaskFieldException("id")
                row
            } catch (e: TaskFieldException) {
                report(TaskDecodeIssue(source, e.field, e.javaClass.simpleName, ++skipped))
                null
            }
        }
        return DecodedTasks(rows, skipped)
    }
}
