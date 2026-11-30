package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal data class ReadTicket(val scope: HostScope, val generation: Long, val revision: Long, val resource: String)
internal data class ServerProjection(
    val tasks: List<Map<String, Any?>> = emptyList(), val pending: List<Map<String, Any?>> = emptyList(),
    val decisions: List<Map<String, Any?>> = emptyList(), val cursor: Long? = null,
    val progress: Map<String, Any?> = emptyMap()
)
/** 唯一服务器投影写入者。游标和投影先原子提交，再发布 StateFlow。 */
internal class EventSynchronizer(private val api: HeyaApi, private val store: LocalStore,
    private val taskDiagnostics: (TaskDecodeIssue) -> Unit = TaskDecodeLog::report) {
    private val lock = Any()
    private var scope: HostScope? = null
    private var generation = 0L
    private var revisions = mutableMapOf<String, Long>()
    private var projection = ServerProjection()
    private var stale = true
    private var watermark: Long? = null
    private var baselineComplete = false
    private var tasksReady = false
    private var pendingReady = false
    private var resetRevision = 0L
    private var homeFailure: Failure? = null
    private var skippedTasks = 0
    private var refreshSequence = 0L
    private val mutable = MutableStateFlow(HomeState())
    val home = mutable.asStateFlow()
    private val pendingState = MutableStateFlow<List<PendingCard>>(emptyList())
    val cards = pendingState.asStateFlow()
    private val cardState = MutableStateFlow(CardState())
    val cardView = cardState.asStateFlow()
    private val progressState = MutableStateFlow<Map<String, Any?>>(emptyMap())
    val progress = progressState.asStateFlow()
    var onTasksChanged: (Set<Long>) -> Unit = {}
    var lastHeartbeatMillis: Long = 0
        private set
    var onReset: (HostScope) -> Unit = {}
    var onReady: suspend (HostScope) -> Unit = {}
    private fun storageScope(s: HostScope) = s.storageScope()
    private fun checkpoint(s: HostScope) = ObjectKey("checkpoint", storageScope(s))
    fun currentScope(): HostScope? = synchronized(lock) { scope }
    fun isFresh(s: HostScope): Boolean = synchronized(lock) { scope == s && !stale }
    fun cursor(): Long? = synchronized(lock) { projection.cursor }
    fun ticket(resource: String): ReadTicket = synchronized(lock) {
        ReadTicket(scope ?: fail(FailureKind.NETWORK), generation, revisions[resource] ?: 0L, resource)
    }
    fun current(ticket: ReadTicket): Boolean = synchronized(lock) { ticket.scope == scope && ticket.generation == generation && ticket.revision == (revisions[ticket.resource] ?: 0L) }
    fun commitIfCurrent(ticket: ReadTicket, block: () -> Unit): Boolean = synchronized(lock) {
        if (!current(ticket)) return@synchronized false
        block(); true
    }
    fun <T> withScope(s: HostScope, block: () -> T): T = synchronized(lock) {
        if (s != scope) fail(FailureKind.NETWORK, "stale-scope")
        block()
    }
    fun attach(s: HostScope) = synchronized(lock) {
        ++generation; scope = s; revisions.clear(); stale = true; watermark = null; baselineComplete = false; tasksReady = false; pendingReady = false
        homeFailure = null; skippedTasks = 0
        projection = store.read(checkpoint(s))?.let {
            val data = json(it)
            require(data.long("schema") == 1L)
            val decoded = TaskSnapshots.decode(data["tasks"], TaskSource.CACHE, taskDiagnostics)
            skippedTasks = decoded.skipped
            ServerProjection(decoded.rows, data.list("pending").map { p -> p.obj() },
                data.list("decisions").map { d -> d.obj() }, (data["cursor"] as? Number)?.toLong())
        } ?: ServerProjection()
        publish()
    }
    fun markStale() = synchronized(lock) { ++generation; stale = true; publish() }
    fun clear() = synchronized(lock) { ++generation; scope = null; projection = ServerProjection(); stale = true; homeFailure = null; skippedTasks = 0; publish() }
    private fun bump(resource: String) { revisions[resource] = (revisions[resource] ?: 0L) + 1 }
    private fun commit(next: ServerProjection) {
        val s = scope ?: fail(FailureKind.NETWORK)
        // Validate before persisting, so malformed durable events never advance the cursor.
        next.tasks.forEach { BusinessCodec.task(it) }; next.pending.forEach { BusinessCodec.pending(it) }
        store.write(checkpoint(s), Json.encode(mapOf("schema" to 1, "tasks" to next.tasks, "pending" to next.pending,
            "decisions" to next.decisions, "cursor" to next.cursor)))
        projection = next; publish()
    }
    private fun publish() {
        val cards = projection.pending.map { BusinessCodec.pending(it) }
        pendingState.value = cards
        cardState.value = CardState(cards, stale || !pendingReady)
        progressState.value = projection.progress
        mutable.value = HomeProjection.project(projection.tasks.map { BusinessCodec.task(it) }, cards, stale)
            .copy(failure = homeFailure, skippedTasks = skippedTasks)
    }
    fun applyTasks(ticket: ReadTicket, data: Map<String, Any?>): Boolean = synchronized(lock) {
        if (!current(ticket)) return@synchronized false
        updateTasks(data["tasks"], TaskSource.GET); true
    }
    private fun changedTasks(ids: Set<Long>) {
        ids.forEach { bump("task:$it") }
        if (ids.isNotEmpty()) onTasksChanged(ids)
    }
    private fun updateTasks(raw: Any?, source: TaskSource) {
        val decoded = TaskSnapshots.decode(raw, source, taskDiagnostics)
        val tasks = decoded.rows
        val before = projection.tasks.associateBy { it.long("id") }
        val after = tasks.associateBy { it.long("id") }
        val changed = (before.keys + after.keys).filter { before[it] != after[it] }.toSet()
        commit(projection.copy(tasks = tasks))
        tasksReady = true; skippedTasks = decoded.skipped; homeFailure = null
        bump("tasks"); publish(); changedTasks(changed)
    }
    fun applyPending(ticket: ReadTicket, data: Map<String, Any?>): Boolean = synchronized(lock) {
        if (!current(ticket)) return@synchronized false
        val items = data.list("items").map { it.obj() }
        val decisions = projection.decisions.filter { d -> items.any { it["target"] == d["target"] && it["id"] == d["targetId"] } }
        commit(projection.copy(pending = mergeDecisions(items, decisions), decisions = decisions)); pendingReady = true; bump("pending"); publish(); true
    }
    fun decision(s: HostScope, key: CardKey, status: String) = synchronized(lock) {
        if (s != scope) return@synchronized
        applyDecision(mapOf("target" to key.target, "targetId" to key.id, "index" to key.questionIndex, "status" to status))
    }
    private fun applyDecision(data: Map<String, Any?>, cursor: Long? = projection.cursor) {
        data.str("target"); data.str("targetId"); data.str("status")
        // Supersede the same key while retaining whole-question endings and individual answers separately.
        val decisions = projection.decisions.filterNot { it["target"] == data["target"] && it["targetId"] == data["targetId"] && (it["index"] as? Number)?.toLong() == (data["index"] as? Number)?.toLong() } + data
        commit(projection.copy(decisions = decisions, pending = mergeDecisions(projection.pending, listOf(data)), cursor = cursor))
        bump("pending")
    }
    private fun mergeDecisions(items: List<Map<String, Any?>>, decisions: List<Map<String, Any?>>): List<Map<String, Any?>> = items.map { item ->
        var result = item
        for (d in decisions) {
            if (item["target"] != d["target"] || item["id"] != d["targetId"]) continue
            if (d["index"] != null && (item["index"] as? Number)?.toLong() != (d["index"] as? Number)?.toLong()) continue
            if (d["index"] == null && item["target"] == "question" && result["answered"] == true) continue
            result = result + mapOf("answered" to true, "status" to d.str("status"))
        }
        result
    }
    /** true 表示需要合并重拉；无 id 快照从不使用 parser 继承的 lastEventId。 */
    fun receive(s: HostScope, connection: Long, event: SseItem): Boolean = synchronized(lock) {
        if (scope != s || generation != connection) return@synchronized false
        if (event is Comment) { lastHeartbeatMillis = System.currentTimeMillis(); return@synchronized false }
        event as SseEvent
        val data = try { json(event.data.toByteArray()) } catch (e: IllegalArgumentException) {
            if (event.event == "tasks") taskDiagnostics(TaskDecodeIssue(TaskSource.SSE, "tasks-envelope", e.javaClass.simpleName, 0))
            throw e
        }
        when (event.event) {
            "hello" -> { watermark = data.long("watermark"); if (baselineComplete && projection.cursor == null) commit(projection.copy(cursor = watermark)); false }
            "reset" -> {
                revisions.keys.toList().forEach { bump(it) }; bump("tasks"); bump("pending")
                ++resetRevision; baselineComplete = false; stale = true; tasksReady = false; pendingReady = false
                skippedTasks = 0
                val ids = projection.tasks.map { it.long("id") }.toSet()
                commit(ServerProjection()); onReset(s); changedTasks(ids); true
            }
            "tasks" -> { updateTasks(data["tasks"], TaskSource.SSE); false }
            "pending" -> { data.long("count"); pendingReady = false; bump("pending"); publish(); true }
            "progress" -> { projection = projection.copy(progress = data); publish(); false }
            "event" -> {
                val id = event.id?.toLongOrNull() ?: throw IllegalArgumentException("Event ID missing")
                require(id > 0 && data.long("id") == id)
                if (id <= (projection.cursor ?: 0)) return@synchronized false
                if (data["kind"] == "decision") applyDecision(data, id) else commit(projection.copy(cursor = id))
                val ids = mutableSetOf<Long>()
                (data["tasks"] as? List<*>)?.mapNotNullTo(ids) { (it as? Number)?.toLong() }
                (data["task"] as? Number)?.toLong()?.let { ids.add(it) }
                changedTasks(ids)
                data["kind"] in setOf("decision", "out")
            }
            else -> false
        }
    }
    suspend fun refreshHome() {
        val attempt = synchronized(lock) {
            homeFailure = null; publish()
            Triple(++refreshSequence, generation, revisions["tasks"] ?: 0L)
        }
        var failureRevision = attempt.third
        val result = outcome {
            coroutineScope {
                val tasksTicket = ticket("tasks"); val pendingTicket = ticket("pending")
                val tasks = async {
                    try { api.request(tasksTicket.scope, "GET", "/api/tasks") } catch (e: IllegalArgumentException) {
                        taskDiagnostics(TaskDecodeIssue(TaskSource.GET, "tasks-envelope", e.javaClass.simpleName, 0))
                        throw e
                    } catch (e: EngineException) {
                        if (e.failure.kind == FailureKind.PROTOCOL && e.failure.code == "response-json")
                            taskDiagnostics(TaskDecodeIssue(TaskSource.GET, "tasks-envelope", e.javaClass.simpleName, 0))
                        throw e
                    }
                }
                val pending = async { api.request(pendingTicket.scope, "GET", "/api/pending") }
                val taskData = tasks.await(); val pendingData = pending.await()
                synchronized(lock) {
                    if (applyTasks(tasksTicket, taskData)) failureRevision = revisions["tasks"] ?: 0L
                    applyPending(pendingTicket, pendingData)
                    if (generation == attempt.second && refreshSequence == attempt.first) {
                        homeFailure = null; publish()
                    }
                }
            }
        }
        if (result is Outcome.Failed) synchronized(lock) {
            // 旧连接、旧刷新或被较新 tasks 快照取代的失败不得重新挂回首页。
            if (generation == attempt.second && refreshSequence == attempt.first && (revisions["tasks"] ?: 0L) == failureRevision) {
                homeFailure = result.failure; publish()
            }
        }
        result.get()
    }
    private suspend fun baseline(s: HostScope, connection: Long) {
        val reset = synchronized(lock) { resetRevision }
        refreshHome()
        // reset 后补读事件历史，恢复仍在 pending 中的 decision 终态。历史不擅自推进 SSE 游标。
        val before = ticket("pending")
        val history = api.request(s, "GET", "/api/history?limit=100")
        synchronized(lock) {
            if (scope != s || generation != connection || reset != resetRevision || !tasksReady || !pendingReady) return
            if (current(before)) {
                history.list("events").map { it.obj() }.asReversed().filter { it["kind"] == "decision" }.forEach { applyDecision(it) }
            }
            baselineComplete = true; stale = false
            commit(projection.copy(cursor = projection.cursor ?: watermark))
        }
        onReady(s)
    }
    suspend fun run(s: HostScope) {
        while (currentCoroutineContext().isActive) {
            try { runStream(s); return }
            catch (e: EngineException) {
                if (e.failure.code != "stream-canceled" && e.failure.kind !in setOf(FailureKind.STARTING, FailureKind.BUSY)) throw e
                // Only the SSE stream exceeded its budget; keep other HTTP streams alive.
                delay(e.failure.retryAfterMillis ?: if (e.failure.code == "stream-canceled") 250 else 1000)
            }
        }
    }
    private suspend fun runStream(s: HostScope): Unit = coroutineScope {
        attach(s)
        val connection = synchronized(lock) { generation }
        val stream = api.events(s, cursor())
        val refreshes = Channel<Unit>(Channel.CONFLATED)
        val refreshWorker = launch {
            for (ignored in refreshes) {
                if (synchronized(lock) { !baselineComplete }) baseline(s, connection) else refreshHome()
            }
        }
        try {
            // SSE is already open before GET begins. Incoming frames invalidate any older GET ticket.
            refreshes.send(Unit)
            val parser = SseParser()
            val liveness = SseLiveness()
            while (true) {
                val next = withTimeout(liveness.remainingMillis()) { stream.chunks.receiveCatching() }
                next.exceptionOrNull()?.let { throw it }
                val chunk = next.getOrNull() ?: break
                for (event in parser.feed(chunk)) {
                    liveness.received(event)
                    if (receive(s, connection, event)) refreshes.trySend(Unit)
                }
            }
            parser.end()
            fail(FailureKind.NETWORK, "events-ended")
        } catch (_: TimeoutCancellationException) { fail(FailureKind.TIMEOUT, "heartbeat-timeout") }
        finally { stream.close(); refreshes.close(); refreshWorker.cancel() }
    }
}

/** 只有完整事件或注释证明 SSE 仍活着；零碎字节不能无限延长心跳期限。 */
internal class SseLiveness(private val clock: () -> Long = { System.nanoTime() / 1_000_000 }, private val timeout: Long = 45_000) {
    private var last = clock()
    fun received(item: SseItem) { when (item) { is Comment, is SseEvent -> last = clock() } }
    fun remainingMillis(): Long {
        val remaining = timeout - (clock() - last)
        if (remaining <= 0) fail(FailureKind.TIMEOUT, "heartbeat-timeout")
        return remaining
    }
}
