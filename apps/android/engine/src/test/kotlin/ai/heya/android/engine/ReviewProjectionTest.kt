package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.collect
import kotlin.test.*

class ReviewProjectionTest {
    @Test fun unchangedTasksAndUnrelatedEventsDoNotInvalidateDetails() {
        val sync = EventSynchronizer(FakeApi(), MemoryStore()); sync.attach(testScope)
        val changes = mutableListOf<Set<Long>>(); sync.onTasksChanged = { changes.add(it) }
        val generation = sync.ticket("tasks").generation
        fun tasks(rows: List<Any>) = sync.receive(testScope, generation, SseEvent("tasks", Json.encode(mapOf("tasks" to rows)).toString(Charsets.UTF_8), null))
        tasks(listOf(row(1), row(2))); changes.clear()
        val ticket = sync.ticket("task:1")
        tasks(listOf(row(1), row(2))); assertTrue(changes.isEmpty()); assertTrue(sync.current(ticket))
        tasks(listOf(row(1), row(2, title = "changed"))); assertEquals(listOf(setOf(2L)), changes); assertTrue(sync.current(ticket))
        changes.clear()
        sync.receive(testScope, generation, SseEvent("event", "{\"id\":11,\"kind\":\"session\"}", "11"))
        assertTrue(changes.isEmpty()); assertTrue(sync.current(ticket))
        sync.receive(testScope, generation, SseEvent("event", "{\"id\":12,\"kind\":\"out\",\"tasks\":[1]}", "12"))
        assertEquals(listOf(setOf(1L)), changes); assertFalse(sync.current(ticket))
    }
    @Test fun changesDuringDetailReadCoalesceToOneMoreRead() = runBlocking {
        withTimeout(4000) {
            val api = FakeApi(); val base = api.handler; val entered = Channel<Int>(8); val release = CompletableDeferred<Unit>(); var reads = 0
            api.handler = { method, path, body -> if (path == "/api/tasks/1") {
                val count = ++reads; entered.send(count); if (count == 1) release.await()
                response(body = mapOf("task" to row(), "timeline" to emptyList<Any>()))
            } else base(method, path, body) }
            val store = MemoryStore(); val sync = EventSynchronizer(api, store); val job = ready(sync)
            val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
            val collecting = launch(start = CoroutineStart.UNDISPATCHED) { repo.observe(testScope, 1).collect {} }
            try {
                sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to listOf(row(title = "start"))))
                assertEquals(1, entered.receive())
                repeat(20) { sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to listOf(row(title = "change-$it")))) }
                release.complete(Unit); assertEquals(2, entered.receive())
                withTimeout(1000) { while (repo.observe(testScope, 1).value.stale) yield() }
                assertEquals(2, reads)
                sync.applyTasks(sync.ticket("tasks"), mapOf("tasks" to listOf(row(title = "change-19"))))
                assertTrue(entered.tryReceive().isFailure)
            } finally { release.complete(Unit); collecting.cancelAndJoin(); repo.close(); job.cancelAndJoin() }
        }
    }
    @Test fun legacyRunningErrorIsInNeedsYouButClosedErrorIsNot() {
        val home = HomeProjection.project(listOf(TaskSummary(1, "running error", "running", displayState = "error"), TaskSummary(2, "closed", "closed", displayState = "error")), emptyList())
        assertEquals(listOf(1L), home.needs.map { it.taskId }); assertEquals(listOf(2L), home.closed.map { it.id })
    }
    @Test fun exifOrientationsRotateAndMirrorBeforeEncoding() {
        // The upper-right pixel (2, 1) of an asymmetric source must land at these signed coordinates.
        val expected = listOf(2f to 1f, -2f to 1f, -2f to -1f, 2f to -1f, 1f to 2f, -1f to 2f, -1f to -2f, 1f to -2f)
        for (orientation in 1..8) {
            val m = imageOrientationMatrix(orientation)
            assertEquals(expected[orientation - 1], (m[0] * 2 + m[1]) to (m[3] * 2 + m[4]))
        }
        assertContentEquals(imageOrientationMatrix(1), imageOrientationMatrix(0))
    }
    @Test fun exifOrientationIsAppliedBeforeJpegEncoding() {
        val source = Any(); val upright = Any(); val steps = mutableListOf<String>()
        val encoded = encodeUprightImage(source, 6, { image, matrix ->
            assertSame(source, image); assertContentEquals(floatArrayOf(0f, -1f, 0f, 1f, 0f, 0f, 0f, 0f, 1f), matrix)
            steps.add("rotate"); upright
        }, { image -> assertSame(upright, image); steps.add("encode"); byteArrayOf(1) }, { image -> assertSame(upright, image); steps.add("release") })
        assertContentEquals(byteArrayOf(1), encoded); assertEquals(listOf("rotate", "encode", "release"), steps)
    }

}
