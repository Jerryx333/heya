package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.*
import kotlin.test.*

class TasksApiTest {
    private val noImages = ImageResolver { _, images -> check(images.isEmpty()); emptyList() }
    @Test fun reopenRefusalKeepsOnlyItsDisplayNote() = runBlocking {
        val api = FakeApi(); val fallback = api.handler
        var note: String? = "任务已交给另一台电脑，请在那台电脑上打开。"
        api.handler = { method, path, body ->
            if (method == "POST") response(409, mapOf("error" to "task-state", "status" to "closed", "note" to note))
            else fallback(method, path, body)
        }
        val store = MemoryStore(); val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            val failure = assertIs<Outcome.Failed>(repo.act(testScope, 1, TaskAction.REOPEN)).failure
            assertEquals(FailureKind.CONFLICT, failure.kind)
            assertEquals(note, failure.note)
            assertFalse(failure.toString().contains(note!!))
            assertNull(assertIs<Outcome.Failed>(repo.act(testScope, 1, TaskAction.CLOSE)).failure.note)
            for (empty in listOf(null, "", "  ")) {
                note = empty
                assertNull(assertIs<Outcome.Failed>(repo.act(testScope, 1, TaskAction.REOPEN)).failure.note)
            }
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun reopenSuccessKeepsOnlyItsDisplayNote() = runBlocking {
        val api = FakeApi(); val fallback = api.handler
        var note: Any? = "已换成默认模型开新会话。"
        api.handler = { method, path, body ->
            if (method == "POST") response(body = mapOf("status" to "idle", "resumed" to false, "note" to note))
            else if (path == "/api/tasks/1") response(body = mapOf("task" to row(), "timeline" to emptyList<Any>()))
            else fallback(method, path, body)
        }
        val store = MemoryStore(); val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            val result = repo.act(testScope, 1, TaskAction.REOPEN).get()
            assertEquals(note, result.note)
            assertFalse(result.toString().contains(note.toString()))
            assertNull(repo.act(testScope, 1, TaskAction.CLOSE).get().note)
            for (empty in listOf(null, "", "  ", 123)) {
                note = empty
                assertNull(repo.act(testScope, 1, TaskAction.REOPEN).get().note)
            }
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun lateCardHttpResultCannotUndoLaterServerDecision() = runBlocking {
        val api = FakeApi(); val fallback = api.handler; val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>()
        api.handler = { method, path, body -> when (path) {
            "/api/pending" -> response(body = mapOf("items" to listOf(approval())))
            "/api/approvals/a" -> { entered.complete(Unit); release.await(); response(body = mapOf("status" to "approved")) }
            else -> fallback(method, path, body)
        } }
        val sync = EventSynchronizer(api, MemoryStore()); val repo = TaskRepository(api, sync, MemoryStore(), noImages); val job = ready(sync)
        try {
            val answer = async { repo.answer(testScope, CardKey("approval", "a"), CardAnswer.Approve) }
            entered.await(); sync.decision(testScope, CardKey("approval", "a"), "voided"); release.complete(Unit)
            answer.await().get(); assertEquals("voided", repo.state.value.items.single().status)
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun lateDetailCannotOverwriteSnapshotAndCacheIsBounded() = runBlocking {
        val api = FakeApi(); val fallback = api.handler; val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>()
        api.handler = { method, path, body -> if (path == "/api/tasks/1") {
            entered.complete(Unit); release.await(); response(body = mapOf("task" to row(title = "旧详情"), "timeline" to emptyList<Any>()))
        } else fallback(method, path, body) }
        val store = MemoryStore(); val sync = EventSynchronizer(api, store); val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            val observed = repo.observe(testScope, 1)
            val reading = async { repo.refresh(testScope, 1) }; entered.await()
            sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to listOf(row(title = "更新"))))
            release.complete(Unit); reading.await().get(); assertNull(observed.value.detail)
            val cache = DetailCache(store)
            for (id in 1L..41L) cache.save(testScope, id, mapOf("task" to row(id), "timeline" to emptyList<Any>()))
            assertNull(cache.read(testScope, 1)); assertNotNull(cache.read(testScope, 41))
            assertEquals(40, store.data.keys.count { it.type == "detail" })
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun outboxResendsSameClientIdAfterRecreationAndDoesNotCrossHosts() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val fallback = api.handler
        val sent = mutableListOf<Map<String, Any?>>()
        api.handler = { method, path, body ->
            if (path.endsWith("/messages")) {
                sent.add(body.obj())
                if (sent.size == 1) fail(FailureKind.NETWORK, delivery = Delivery.MAY_HAVE_EXECUTED)
                response(body = mapOf("requestId" to "app:${body.obj().str("clientId")}"))
            } else fallback(method, path, body)
        }
        val sync = EventSynchronizer(api, store); val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("只送一次")))
            val persisted = MessageOutbox(store).all(testScope).single()
            assertEquals("unknown", persisted.stage)
            assertTrue(MessageOutbox(store).all(testScope.copy(hostId = "other")).isEmpty())
            repo.close()
            val recreated = TaskRepository(api, sync, store, noImages)
            try {
                assertEquals(persisted.clientId, recreated.pendingMessages(testScope).value.single().clientId)
                recreated.retryMessages(testScope).get()
            } finally { recreated.close() }
            assertEquals(sent[0]["clientId"], sent[1]["clientId"])
            assertEquals(sent[0], sent[1]); assertTrue(MessageOutbox(store).all(testScope).isEmpty())
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun createUnknownNeverEntersMessageOutboxOrGetsRecreated() = runBlocking {
        val api = FakeApi(); val fallback = api.handler; var creates = 0
        api.handler = { method, path, body ->
            if (method == "POST" && path == "/api/tasks") {
                creates++; assertFalse(body.obj().containsKey("clientId")); fail(FailureKind.NETWORK, delivery = Delivery.MAY_HAVE_EXECUTED)
            } else fallback(method, path, body)
        }
        val store = MemoryStore(); val sync = EventSynchronizer(api, store); val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            val result = repo.create(testScope, NewTaskDraft("开任务")).get()
            assertIs<CreateResult.Uncertain>(result)
            repo.resumeOutbox(testScope); assertEquals(1, creates)
            assertTrue(MessageOutbox(store).all(testScope).isEmpty())
            val restored = CreationAttempts(store).observe(testScope).value.single()
            assertEquals("unknown", restored.stage); assertEquals(result.localAttemptId, restored.id)
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun decided409MergesTerminalStateWithoutReplay() = runBlocking {
        val api = FakeApi(); val fallback = api.handler; var answers = 0
        api.handler = { method, path, body -> when (path) {
            "/api/pending" -> response(body = mapOf("items" to listOf(approval())))
            "/api/approvals/a" -> { answers++; response(409, mapOf("error" to "decided", "status" to "rejected")) }
            else -> fallback(method, path, body)
        } }
        val store = MemoryStore(); val sync = EventSynchronizer(api, store); val repo = TaskRepository(api, sync, store, noImages); val job = ready(sync)
        try {
            assertIs<Outcome.Success<Unit>>(repo.answer(testScope, CardKey("approval", "a"), CardAnswer.Approve))
            assertEquals("rejected", sync.cards.value.single().status)
            repo.refresh(testScope).get(); assertTrue(sync.cards.value.single().answered)
            assertIs<Outcome.Failed>(repo.answer(testScope, CardKey("approval", "a"), CardAnswer.Approve)); assertEquals(1, answers)
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun uncertainStopReadsStateBeforeAnyFurtherAction() = runBlocking {
        val api = FakeApi(); val fallback = api.handler; var stops = 0
        api.handler = { method, path, body -> when (path) {
            "/api/tasks/1/stop" -> { stops++; fail(FailureKind.NETWORK, delivery = Delivery.MAY_HAVE_EXECUTED) }
            "/api/tasks/1" -> response(body = mapOf("task" to (row() + ("status" to "stopped")), "timeline" to emptyList<Any>()))
            else -> fallback(method, path, body)
        } }
        val sync = EventSynchronizer(api, MemoryStore()); val repo = TaskRepository(api, sync, MemoryStore(), noImages); val job = ready(sync)
        try { repo.act(testScope, 1, TaskAction.STOP).get(); assertEquals(1, stops) } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun startingUsesRetryAfterAndFreshSignatureAndOnlyStartingRetriesPosts() = runBlocking {
        val keys = FakeKeys(); val identity = CloudIdentity("account", "device", keys.createP256())
        val requests = mutableListOf<HttpRequest>(); val pauses = mutableListOf<Long>(); var nonce = 0
        val transport = object : HostTransport {
            override fun close() {}
            override suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream {
                requests.add(request)
                val stream = FakeStream(if (requests.size == 1) 503 else 200, listOf("Retry-After" to "2"))
                stream.input.send(Json.encode(if (requests.size == 1) mapOf("error" to "starting") else mapOf("id" to 1)))
                stream.input.close(); return stream
            }
        }
        val api = SignedHeyaApi({ identity }, { transport }, RequestSigner(keys, { 100L }, { "nonce-${++nonce}-long-enough" }), { "en" }, pause = { pauses.add(it) })
        assertEquals(1L, api.request(testScope, "POST", "/api/tasks", mapOf("prompt" to "test"))["id"])
        assertEquals(listOf(2000L), pauses); assertEquals(2, requests.size)
        assertNotEquals(requests[0].headers.toMap()["X-Heya-Nonce"], requests[1].headers.toMap()["X-Heya-Nonce"])
        assertEquals(requests[0].body, requests[1].body)
        assertEquals(FailureKind.MAC_LOCKED, response(403, mapOf("error" to "account-offline")).failure().kind)
        assertEquals(FailureKind.BUSY, response(503, mapOf("error" to "busy")).failure().kind)
    }
}
