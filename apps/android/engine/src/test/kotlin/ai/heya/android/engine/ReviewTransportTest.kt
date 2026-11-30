package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*

class ReviewTransportTest {
    private class Frames : FrameSession {
        val input = Channel<TunnelFrame>(Channel.UNLIMITED)
        val output = Channel<TunnelFrame>(Channel.UNLIMITED)
        val writing = AtomicInteger()
        var closed = false
        override suspend fun send(frame: TunnelFrame) {
            check(writing.incrementAndGet() == 1)
            try { yield(); output.send(frame) } finally { writing.decrementAndGet() }
        }
        override suspend fun receive() = input.receive()
        override fun close() { closed = true; input.cancel(); output.close() }
    }
    @Test fun twentyFourKiBFramesFitByteBudgetAndOverflowIsOnlyOneStream() = runBlocking {
        withTimeout(5000) {
            val frames = Frames(); val transport = MultiplexTransport(testScope, frames)
            try {
                val slow = transport.open(testScope, HttpRequest("GET", "/api/events"))
                val other = transport.open(testScope, HttpRequest("GET", "/api/tasks"))
                frames.input.send(TunnelFrame.responseHead(1, 200, emptyList()))
                repeat(20) { frames.input.send(TunnelFrame(FrameType.RESPONSE_BODY, 1, ByteArray(4096) { it.toByte() })) }
                frames.input.send(TunnelFrame.responseHead(2, 200, emptyList()))
                other.head() // reader processed every preceding body frame before consumer starts
                repeat(20) { assertContentEquals(ByteArray(4096) { it.toByte() }, slow.chunks.receive()) }
                repeat(66) { frames.input.send(TunnelFrame(FrameType.RESPONSE_BODY, 1, ByteArray(65536))) }
                var canceled: TunnelFrame
                do { canceled = frames.output.receive() } while (canceled.type != FrameType.CANCEL)
                assertEquals(1L, canceled.streamId); assertFalse(frames.closed)
                frames.input.send(TunnelFrame(FrameType.RESPONSE_BODY, 2, "healthy".toByteArray()))
                frames.input.send(TunnelFrame(FrameType.RESPONSE_END, 2))
                assertEquals("healthy", other.chunks.receive().toString(Charsets.UTF_8))
                slow.close(); other.close()
            } finally { transport.close() }
        }
    }
    @Test fun concurrentEightStreamsWithBodiesHaveExactlyOneWriter() = runBlocking {
        withTimeout(5000) {
            val frames = Frames(); val transport = MultiplexTransport(testScope, frames)
            val bodies = (1..8).map { ByteArray(256 * 1024) { at -> (it + at).toByte() } }
            try {
                val pending = bodies.mapIndexed { i, body -> async { transport.open(testScope, HttpRequest("POST", "/api/test/$i", body = Bytes(body))) } }
                val paths = mutableMapOf<Long, Int>(); val output = mutableMapOf<Long, java.io.ByteArrayOutputStream>(); val ends = mutableSetOf<Long>()
                while (ends.size < 8) {
                    val frame = frames.output.receive()
                    when (frame.type) {
                        FrameType.REQUEST_HEAD -> { paths[frame.streamId] = json(frame.body).str("path").substringAfterLast('/').toInt(); output[frame.streamId] = java.io.ByteArrayOutputStream() }
                        FrameType.REQUEST_BODY -> output.getValue(frame.streamId).write(frame.body)
                        FrameType.REQUEST_END -> ends.add(frame.streamId)
                        else -> error("Unexpected request frame")
                    }
                }
                for ((id, index) in paths) {
                    assertContentEquals(bodies[index], output.getValue(id).toByteArray())
                    frames.input.send(TunnelFrame.responseHead(id, 200, emptyList()))
                    repeat(4) { frames.input.send(TunnelFrame(FrameType.RESPONSE_BODY, id, bodies[index].copyOfRange(it * 65536, (it + 1) * 65536))) }
                    frames.input.send(TunnelFrame(FrameType.RESPONSE_END, id))
                }
                pending.forEachIndexed { i, deferred ->
                    val stream = deferred.await(); assertEquals(200, stream.head().status)
                    val actual = java.io.ByteArrayOutputStream(); for (chunk in stream.chunks) actual.write(chunk)
                    assertContentEquals(bodies[i], actual.toByteArray()); stream.close()
                }
            } finally { transport.close() }
        }
    }
    @Test fun heartbeatCommentsReachSynchronizerWithoutJsonOrCursorChange() {
        val sync = EventSynchronizer(FakeApi(), MemoryStore()); sync.attach(testScope)
        val parser = SseParser()
        val frame = parser.feed(": alive\n\n".toByteArray()).single()
        assertIs<Comment>(frame)
        sync.receive(testScope, sync.ticket("tasks").generation, frame)
        assertTrue(sync.lastHeartbeatMillis > 0); assertNull(sync.cursor())
    }
    @Test fun commentHeartbeatExtendsDeadlineButSilenceExpires() {
        var now = 0L
        val liveness = SseLiveness({ now }, 100)
        now = 99
        liveness.received(SseParser().feed(": ping\n\n".toByteArray()).single())
        now = 150; assertEquals(49L, liveness.remainingMillis())
        now = 199; assertFailsWith<EngineException> { liveness.remainingMillis() }
    }
    @Test fun sseOverflowReopensOnlyEventStreamAndKeepsSyncRunning() = runBlocking<Unit> {
        withTimeout(3000) {
            val first = FakeStream(); val second = FakeStream(); val opened = Channel<Int>(2); var opens = 0
            val api = object : FakeApi() {
                override suspend fun events(scope: HostScope, cursor: Long?): ResponseStream {
                    opens++; opened.send(opens)
                    return (if (opens == 1) first else second).also { it.input.send("event: hello\ndata: {\"watermark\":10}\n\n".toByteArray()) }
                }
            }
            val sync = EventSynchronizer(api, MemoryStore()); val job = ready(sync)
            try {
                assertEquals(1, opened.receive())
                first.input.close(EngineException(Failure(FailureKind.NETWORK, "stream-canceled", null, Delivery.MAY_HAVE_EXECUTED)))
                assertEquals(2, opened.receive()); assertTrue(first.closed); assertTrue(job.isActive)
            } finally { job.cancelAndJoin() }
        }
    }

}
