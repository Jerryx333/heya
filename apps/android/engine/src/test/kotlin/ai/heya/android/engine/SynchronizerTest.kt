package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlin.test.*

class SynchronizerTest {
    @Test fun lateGetCannotOverwriteSnapshotOrDecisionAndOldGenerationIsIgnored() = runBlocking {
        val sync = EventSynchronizer(FakeApi(), MemoryStore()); sync.attach(testScope)
        val tasks = sync.ticket("tasks"); val pending = sync.ticket("pending")
        sync.receive(testScope, tasks.generation, SseEvent("tasks", Json.encode(mapOf("tasks" to listOf(row(title = "新")))).toString(Charsets.UTF_8), ""))
        assertFalse(sync.applyTasks(tasks, mapOf("tasks" to listOf(row(title = "旧")))))
        sync.decision(testScope, CardKey("approval", "a"), "approved")
        assertFalse(sync.applyPending(pending, mapOf("items" to listOf(approval()))))
        sync.applyPending(sync.ticket("pending"), mapOf("items" to listOf(approval())))
        assertTrue(sync.cards.value.single().answered)
        assertEquals("新", sync.home.value.done.single().title)
        sync.attach(testScope.copy(identityEpoch = 2))
        assertFalse(sync.applyTasks(tasks, mapOf("tasks" to emptyList<Any>())))
    }
    @Test fun cursorAndProjectionCommitTogetherResetDoesNotDeleteOutboxOrPin() {
        val store = MemoryStore(); val sync = EventSynchronizer(FakeApi(), store); sync.attach(testScope)
        val generation = sync.ticket("tasks").generation
        store.write(ObjectKey("pin", "account", "host"), byteArrayOf(1))
        MessageOutbox(store).enqueue(testScope, 1, MessageDraft("未发送"))
        val event = SseEvent("event", "{\"id\":11,\"kind\":\"future\"}", "11")
        store.failWrites = true
        assertFailsWith<EngineException> { sync.receive(testScope, generation, event) }; assertNull(sync.cursor())
        store.failWrites = false; sync.receive(testScope, generation, event); assertEquals(11, sync.cursor())
        sync.receive(testScope, generation, event); assertEquals(11, sync.cursor())
        sync.receive(testScope, generation, SseEvent("progress", "{\"phase\":\"working\"}", "99")); assertEquals(11, sync.cursor())
        assertEquals("working", sync.progress.value["phase"])
        sync.receive(testScope, generation, SseEvent("reset", "{}", "99")); assertNull(sync.cursor())
        assertEquals(1, MessageOutbox(store).all(testScope).size)
        assertContentEquals(byteArrayOf(1), store.read(ObjectKey("pin", "account", "host")))
    }
    @Test fun sseResumeOpensBeforeGetsAndResetRebuildsBaseline() = runBlocking {
        withTimeout(3000) {
            val store = MemoryStore(); val prep = EventSynchronizer(FakeApi(), store); prep.attach(testScope)
            prep.receive(testScope, prep.ticket("tasks").generation, SseEvent("event", "{\"id\":5,\"kind\":\"future\"}", "5"))
            val api = FakeApi(); val original = api.handler
            var taskReads = 0
            api.handler = { method, path, body ->
                assertTrue(api.cursors.isNotEmpty(), "SSE must already be open")
                if (path == "/api/tasks") { taskReads++; response(body = mapOf("tasks" to listOf(row(title = "baseline-$taskReads")))) }
                else original(method, path, body)
            }
            val sync = EventSynchronizer(api, store); val job = ready(sync)
            try {
                assertEquals(listOf<Long?>(5L), api.cursors); assertEquals(5L, sync.cursor(), "hello must not skip backlog")
                val update = "id: 6\nevent: event\ndata: {\"id\":6,\"kind\":\"future\"}\n\n"
                update.toByteArray().forEach { api.stream.input.send(byteArrayOf(it)) }
                while (sync.cursor() != 6L) yield()
                api.stream.input.send("event: reset\ndata: {}\n\n".toByteArray())
                sync.home.first { !it.stale && it.done.firstOrNull()?.title == "baseline-2" }
                assertTrue(taskReads >= 2)
            } finally { job.cancelAndJoin() }
            assertTrue(api.stream.closed)
        }
    }
    @Test fun wholeQuestionEndingPreservesAnsweredChildAndUnknownTerminalDisablesRest() {
        val sync = EventSynchronizer(FakeApi(), MemoryStore()); sync.attach(testScope)
        fun question(index: Int) = mapOf("target" to "question", "id" to "q", "index" to index, "eventId" to 1,
            "question" to mapOf("kind" to "ask", "item" to mapOf("question" to "选？", "options" to emptyList<Any>())))
        sync.applyPending(sync.ticket("pending"), mapOf("items" to listOf(question(0), question(1))))
        sync.decision(testScope, CardKey("question", "q", 0), "answered")
        sync.decision(testScope, CardKey("question", "q"), "future-terminal")
        assertEquals(listOf("answered", "future-terminal"), sync.cards.value.map { it.status })
        assertTrue(sync.cards.value.all { it.answered })
        sync.applyPending(sync.ticket("pending"), mapOf("items" to listOf(question(0), question(1))))
        assertEquals(listOf("answered", "future-terminal"), sync.cards.value.map { it.status })
    }
}
