package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlin.test.*

class TaskSnapshotRegressionTest {
    private fun snapshot() = json(javaClass.getResourceAsStream("/home/heya-tasks-snapshot.json")!!.readBytes())
    private fun sample() = snapshot().list("tasks").single().obj()
    private fun event(data: Map<String, Any?>) = SseEvent("tasks", Json.encode(data).toString(Charsets.UTF_8), null)

    @Test fun realHeyaSampleAlreadyParsesAndNeedsProjectionMustKeepItsTitle() {
        val task = BusinessCodec.task(sample())
        assertEquals("任务", task.title)
        assertEquals(TaskColumn.DONE, task.column)
        assertNull(task.latestReport); assertNull(task.reportedAt)
        val home = HomeProjection.project(listOf(task.copy(column = TaskColumn.YOU)), emptyList())
        assertEquals("任务", home.needs.single().task?.title)
    }

    @Test fun getAndSseSkipOnlyInvalidRowsAndLogNoContent() {
        for (source in listOf(TaskSource.GET, TaskSource.SSE)) {
            val issues = mutableListOf<TaskDecodeIssue>()
            val store = MemoryStore()
            val sync = EventSynchronizer(FakeApi(), store, issues::add); sync.attach(testScope)
            val secret = "fake-private-title-token-103"
            val data = mapOf("tasks" to listOf(sample(), sample() + mapOf("id" to secret, "title" to secret),
                sample() + mapOf("id" to 3, "title" to "另一单", "status" to "running", "column" to "running"),
                secret, sample() + mapOf("id" to 4, "status" to null)))
            if (source == TaskSource.GET) sync.applyTasks(sync.ticket("tasks"), data)
            else sync.receive(testScope, sync.ticket("tasks").generation, event(data))
            assertEquals("任务", sync.home.value.done.single().title)
            assertEquals(3L, sync.home.value.running.single().id)
            assertEquals(3, sync.home.value.skippedTasks)
            assertEquals(listOf("id", "tasks[]", "status"), issues.map { it.field })
            assertTrue(issues.all { it.source == source && it.exceptionType == "TaskFieldException" })
            assertFalse(issues.joinToString { it.safeMessage() }.contains(secret))
            assertFalse(store.data.values.any { it.toString(Charsets.UTF_8).contains(secret) })
            val restored = EventSynchronizer(FakeApi(), store, issues::add); restored.attach(testScope)
            assertEquals(sync.home.value.done, restored.home.value.done)
            assertEquals(sync.home.value.running, restored.home.value.running)
        }
    }

    @Test fun nullableAndMissingDisplayFieldsUseDefaults() {
        val optional = listOf("title", "createdAt", "reportedAt", "latestReport", "column", "columnReason", "displayState",
            "step", "background", "dirWait", "unseen", "pinned", "later", "incomplete", "decide", "asks",
            "seat", "model", "effort", "endedAt", "turnAt", "selection")
        for (raw in listOf(sample() + optional.associateWith { null }, sample() - optional.toSet())) {
            val task = BusinessCodec.task(raw)
            assertEquals("", task.title); assertNull(task.createdAt); assertNull(task.reportedAt)
            assertNull(task.latestReport); assertNull(task.column); assertNull(task.step)
            assertTrue(task.background.isEmpty()); assertFalse(task.pinned); assertFalse(task.unseen)
        }
        for (id in listOf(0, -1, "1", java.math.BigDecimal("1.5"), java.math.BigDecimal("9223372036854775808"))) {
            assertEquals("id", assertFailsWith<TaskFieldException> { BusinessCodec.task(sample() + ("id" to id)) }.field)
        }
    }

    @Test fun malformedEnvelopeDoesNotEraseGoodSnapshotAndEmptySnapshotDoes() {
        val issues = mutableListOf<TaskDecodeIssue>()
        val sync = EventSynchronizer(FakeApi(), MemoryStore(), issues::add); sync.attach(testScope)
        sync.applyTasks(sync.ticket("tasks"), snapshot())
        assertFailsWith<TaskFieldException> { sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to null)) }
        assertEquals("tasks", issues.single().field)
        assertEquals(1, sync.home.value.done.size)
        sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to emptyList<Any>()))
        assertTrue(sync.home.value.done.isEmpty()); assertEquals(0, sync.home.value.skippedTasks)
    }

    @Test fun damagedCachedRowAndDuplicateIdCannotDiscardOtherTasks() {
        val issues = mutableListOf<TaskDecodeIssue>()
        val store = MemoryStore()
        store.write(ObjectKey("checkpoint", testScope.storageScope()), Json.encode(mapOf(
            "schema" to 1, "tasks" to listOf(sample(), null, sample()), "pending" to emptyList<Any>(),
            "decisions" to emptyList<Any>(), "cursor" to 7)))
        val sync = EventSynchronizer(FakeApi(), store, issues::add); sync.attach(testScope)
        assertEquals("任务", sync.home.value.done.single().title)
        assertEquals(2, sync.home.value.skippedTasks); assertEquals(7L, sync.cursor())
        assertTrue(issues.all { it.source == TaskSource.CACHE })
        assertEquals(listOf("tasks[]", "id"), issues.map { it.field })
    }

    @Test fun refreshSuccessAndIdenticalSseSnapshotClearExpiredErrors() = runBlocking {
        val api = FakeApi(); val base = api.handler
        val sync = EventSynchronizer(api, MemoryStore()); sync.attach(testScope)
        api.handler = { _, _, _ -> fail(FailureKind.NETWORK) }
        assertIs<Outcome.Failed>(outcome { sync.refreshHome() })
        assertEquals(FailureKind.NETWORK, sync.home.value.failure?.kind)
        sync.receive(testScope, sync.ticket("tasks").generation, event(mapOf("tasks" to emptyList<Any>())))
        assertNull(sync.home.value.failure)
        assertIs<Outcome.Failed>(outcome { sync.refreshHome() })
        assertNotNull(sync.home.value.failure)
        api.handler = base
        sync.refreshHome(); assertNull(sync.home.value.failure)
        api.handler = { _, _, _ -> fail(FailureKind.NETWORK) }
        assertIs<Outcome.Failed>(outcome { sync.refreshHome() })
        assertNotNull(sync.home.value.failure, "fresh connection must not hide a current failure")
        Unit
    }

    @Test fun malformedJsonLogsOnlyTheEnvelopeLocation() = runBlocking {
        val issues = mutableListOf<TaskDecodeIssue>()
        val api = FakeApi(); val base = api.handler
        api.handler = { method, path, body -> if (path == "/api/tasks")
            HttpResponse(200, emptyList(), Bytes("{fake-secret-103".toByteArray())) else base(method, path, body) }
        val sync = EventSynchronizer(api, MemoryStore(), issues::add); sync.attach(testScope)
        assertIs<Outcome.Failed>(outcome { sync.refreshHome() })
        assertEquals(TaskSource.GET, issues.single().source)
        assertEquals("tasks-envelope", issues.single().field)
        assertFalse(issues.single().safeMessage().contains("fake-secret"))
        assertFailsWith<IllegalArgumentException> {
            sync.receive(testScope, sync.ticket("tasks").generation, SseEvent("tasks", "{fake-secret-103", null))
        }
        assertEquals(TaskSource.SSE, issues.last().source)
    }

    @Test fun lateRefreshFailureCannotReplaceNewSnapshotOrNewHost() = runBlocking {
        withTimeout(3000) {
            for (switchHost in listOf(false, true)) {
                val api = FakeApi(); val base = api.handler
                val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>()
                api.handler = { method, path, body ->
                    if (path == "/api/tasks") { entered.complete(Unit); release.await(); fail(FailureKind.NETWORK) }
                    else base(method, path, body)
                }
                val sync = EventSynchronizer(api, MemoryStore()); sync.attach(testScope)
                val request = async { outcome { sync.refreshHome() } }; entered.await()
                if (switchHost) sync.attach(testScope.copy(hostId = "other"))
                else sync.receive(testScope, sync.ticket("tasks").generation, event(snapshot()))
                release.complete(Unit); assertIs<Outcome.Failed>(request.await())
                assertNull(sync.home.value.failure)
                if (!switchHost) assertEquals("任务", sync.home.value.done.single().title)
            }
        }
    }
}
