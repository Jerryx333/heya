package ai.heya.android.contracts

import kotlinx.coroutines.flow.StateFlow

enum class TaskColumn { YOU, RUNNING, WAITING, DONE, CLOSED, UNKNOWN }
enum class TaskRowIcon { HAND, SPINNER, CLOCK, CHECK, CLOSED, UNKNOWN }
data class TaskStep(val summary: String, val at: Long)
data class BackgroundItem(val kind: String, val label: String, val startedAt: Long, val service: Boolean)
data class TaskSummary(
    val id: Long, val title: String, val status: String,
    val column: TaskColumn? = null, val columnReason: String? = null, val displayState: String? = null,
    val createdAt: Long? = null, val reportedAt: Long? = null, val latestReport: String? = null,
    val unseen: Boolean = false, val pinned: Boolean = false, val later: Boolean = false,
    val incomplete: Boolean = false, val decide: Boolean = false, val asks: Boolean = false,
    val step: TaskStep? = null, val background: List<BackgroundItem> = emptyList(),
    val directoryWaiting: Boolean = false, val rawColumn: String? = null, val closedAt: Long? = null,
    val icon: String? = null, val waitingTitle: String? = null
)
data class HomeState(
    val needs: List<NeedRow> = emptyList(), val newReports: List<TaskSummary> = emptyList(),
    val running: List<TaskSummary> = emptyList(), val waiting: List<TaskSummary> = emptyList(),
    val done: List<TaskSummary> = emptyList(), val later: List<TaskSummary> = emptyList(),
    val closed: List<TaskSummary> = emptyList(), val stale: Boolean = true,
    val failure: Failure? = null, val skippedTasks: Int = 0
)
data class NeedRow(val taskId: Long?, val cards: List<CardKey>, val task: TaskSummary? = null) {
    val rowIcon: TaskRowIcon? get() = if (cards.isNotEmpty()) TaskRowIcon.HAND else task?.let(HomeProjection::rowIcon)
    val showsOwnerBadge: Boolean get() = cards.isNotEmpty() || task?.let(HomeProjection::showsOwnerBadge) != false
}
data class Attachment(val id: String, val mime: String, val size: Long)
data class StagedImage(val localId: String, val mime: String, val size: Long)
data class TimelineEntry(val key: String, val kind: String, val at: Long?, val text: String, val reportRef: String?, val attachments: List<Attachment>)
data class TaskDetail(val task: TaskSummary, val timeline: List<TimelineEntry>, val hasEarlier: Boolean)
data class TaskPageState(val detail: TaskDetail? = null, val stale: Boolean = true, val failure: Failure? = null)
data class NewTaskDraft(val prompt: String, val images: List<StagedImage> = emptyList())
data class MessageDraft(val text: String, val images: List<StagedImage> = emptyList(), val replyRef: String? = null)
data class MessageReceipt(val clientId: String, val requestId: String)
data class PendingMessage(val clientId: String, val taskId: Long, val text: String, val stage: String)
data class TaskCreationAttempt(val id: String, val stage: String, val taskId: Long?)
data class TaskActionResult(val note: String? = null) {
    // Display text belongs to the page, not diagnostic output.
    override fun toString(): String = "TaskActionResult"
}
enum class TaskAction(val wire: String) { STOP("stop"), CLOSE("close"), REOPEN("reopen") }
sealed interface CreateResult {
    data class Created(val task: TaskSummary) : CreateResult
    data class Uncertain(val localAttemptId: String) : CreateResult
}
interface Tasks {
    val home: StateFlow<HomeState>
    suspend fun refreshHome(): Outcome<Unit>
    fun observe(scope: HostScope, id: Long): StateFlow<TaskPageState>
    suspend fun refresh(scope: HostScope, id: Long): Outcome<TaskDetail>
    suspend fun loadEarlier(scope: HostScope, id: Long, from: Long): Outcome<TaskDetail>
    suspend fun create(scope: HostScope, draft: NewTaskDraft): Outcome<CreateResult>
    suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt>
    fun pendingMessages(scope: HostScope): StateFlow<List<PendingMessage>>
    suspend fun retryMessages(scope: HostScope): Outcome<Unit>
    suspend fun discardMessage(clientId: String): Outcome<Unit>
    fun creationAttempts(scope: HostScope): StateFlow<List<TaskCreationAttempt>>
    suspend fun act(scope: HostScope, id: Long, action: TaskAction): Outcome<TaskActionResult>
    suspend fun markSeen(scope: HostScope, id: Long, reportId: String): Outcome<Unit>
}
