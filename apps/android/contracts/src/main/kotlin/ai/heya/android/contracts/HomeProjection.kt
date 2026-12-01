package ai.heya.android.contracts

/** 移植 HomeLogic.swift 的 HomeLists.make；排序与业务列相互独立。 */
object HomeProjection {
    /** Null leaves icons to the legacy status line when both fields are absent. */
    fun rowIcon(task: TaskSummary): TaskRowIcon? {
        val icon = task.icon?.takeIf { it.isNotEmpty() }
        TaskRowIcon.entries.firstOrNull { it != TaskRowIcon.UNKNOWN && it.name.equals(icon, ignoreCase = true) }
            ?.let { return it }
        return when (task.column) {
            TaskColumn.YOU -> TaskRowIcon.HAND
            TaskColumn.RUNNING -> TaskRowIcon.SPINNER
            TaskColumn.WAITING -> TaskRowIcon.CLOCK
            TaskColumn.DONE -> TaskRowIcon.CHECK
            TaskColumn.CLOSED -> TaskRowIcon.CLOSED
            TaskColumn.UNKNOWN -> TaskRowIcon.UNKNOWN
            null -> if (icon == null) null else TaskRowIcon.UNKNOWN
        }
    }

    fun showsOwnerBadge(task: TaskSummary): Boolean = task.column == TaskColumn.YOU || rowIcon(task) == null

    private val TaskSummary.open get() = status in setOf("running", "idle", "closing", "stopping")
    private val TaskSummary.lastAt get() = maxOf(createdAt ?: 0, reportedAt ?: 0)
    private val TaskSummary.owner get() = if (column != null) column == TaskColumn.YOU else displayState == "waiting" && !incomplete || decide
    private val TaskSummary.failed get() = if (column != null) column == TaskColumn.YOU && columnReason == "error" else open && !underway && displayState == "error"
    private val TaskSummary.backgroundRunning get() = status == "idle" && displayState != "error" && background.any { !it.service }
    private val TaskSummary.unread get() = unseen && !(backgroundRunning && displayState == "done" && !decide) && column != TaskColumn.RUNNING
    private val TaskSummary.underway get() = if (column != null) column == TaskColumn.RUNNING else
        status in setOf("running", "closing", "stopping") || backgroundRunning || directoryWaiting
    private val TaskSummary.newReport get() = unread && column in setOf(TaskColumn.DONE, TaskColumn.WAITING)
    private val TaskSummary.rank get() = when {
        owner || displayState == "error" -> 0
        unread || status == "running" || backgroundRunning -> 1
        status == "running" || status == "idle" -> 2
        else -> 3
    }
    private val recent = compareBy<TaskSummary> { it.rank }.thenByDescending { it.lastAt }.thenByDescending { it.id }
    private val moved = compareByDescending<TaskSummary> { it.lastAt }.thenByDescending { it.id }
    fun project(tasks: List<TaskSummary>, pending: List<PendingCard>, stale: Boolean = false): HomeState {
        val needs = linkedMapOf<Long?, MutableList<CardKey>>()
        pending.filter { !it.answered }.forEach { needs.getOrPut(it.taskId) { mutableListOf() }.add(it.key) }
        tasks.sortedWith(recent).filter { it.owner || it.column == null && it.open && it.displayState == "error" }
            .forEach { needs.getOrPut(it.id) { mutableListOf() } }
        val reports = tasks.filter { (if (it.column != null) it.newReport else it.unread) && it.id !in needs }.sortedWith(moved)
        val open = tasks.filter { it.open }.sortedWith(compareByDescending<TaskSummary> { it.pinned }.then(recent))
        val later = tasks.filter { it.later && !it.newReport && (!it.open || !it.underway && !it.failed && !(it.column != null && it.owner)) }
            .sortedWith(Comparator { a, b -> if (a.open) recent.compare(a, b) else moved.compare(a, b) })
        val byId = tasks.associateBy { it.id }
        return HomeState(needs.map { NeedRow(it.key, it.value.toList(), byId[it.key]) }, reports,
            open.filter { it.underway }, open.filter { it.column == TaskColumn.WAITING && !it.later && !it.newReport },
            open.filter { if (it.column != null) it.column !in setOf(TaskColumn.YOU, TaskColumn.RUNNING, TaskColumn.WAITING) && !it.later && !it.newReport
                else !it.underway && !it.failed && !it.later }, later,
            tasks.filter { !it.open && !it.later }.sortedWith(compareByDescending<TaskSummary> { it.closedAt ?: it.lastAt }.thenByDescending { it.id }), stale)
    }
}
