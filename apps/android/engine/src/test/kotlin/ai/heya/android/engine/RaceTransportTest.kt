package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import java.io.Closeable
import kotlin.test.*

class RaceTransportTest {
    private class Resource : Closeable { var closed = false; override fun close() { closed = true } }
    @Test fun staggerFirstWinnerClosesLateUncooperativeLoser() = runBlocking {
        val nodes = testNodeOrder(region = CloudNodeId.CN).nodes
        val cn = Resource(); val intl = Resource(); val entered = CompletableDeferred<Unit>(); val winnerReady = CompletableDeferred<Unit>()
        val pauses = mutableListOf<Long>()
        val result = raceNodes(nodes, 250, { pauses.add(it) }) { node ->
            if (node.id == CloudNodeId.CN) { entered.complete(Unit); withContext(NonCancellable) { winnerReady.await(); delay(10) }; cn }
            else { entered.await(); winnerReady.complete(Unit); intl }
        }
        assertEquals(listOf(250L), pauses); assertSame(intl, result.second)
        assertTrue(cn.closed); assertFalse(intl.closed); intl.close()
    }
    @Test fun cancellationCannotResurrectAConnection() = runBlocking {
        val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>(); val resource = Resource()
        val dial = launch { raceNodes(testNodeOrder().nodes.take(1), 250) { entered.complete(Unit); withContext(NonCancellable) { release.await() }; resource } }
        entered.await(); dial.cancel(); release.complete(Unit); dial.join()
        assertTrue(resource.closed)
    }
    @Test fun fatalRevocationCancelsOtherNode() = runBlocking {
        val canceled = CompletableDeferred<Unit>()
        val result = outcome {
            raceNodes(testNodeOrder(region = CloudNodeId.CN).nodes, 0) { node ->
                if (node.id == CloudNodeId.INTL) { yield(); fail(FailureKind.HOST_KEY_CHANGED) }
                try { awaitCancellation() } finally { canceled.complete(Unit) }
            }
        }
        assertEquals(FailureKind.HOST_KEY_CHANGED, (result as Outcome.Failed).failure.kind)
        assertTrue(canceled.isCompleted)
    }
    private class Frames : FrameSession {
        val sent = Channel<TunnelFrame>(64); val received = Channel<TunnelFrame>(64)
        var sending = false
        override suspend fun send(frame: TunnelFrame) { check(!sending); sending = true; yield(); sent.send(frame); sending = false }
        override suspend fun receive() = received.receive()
        override fun close() { received.cancel(); sent.close() }
    }
    @Test fun multiplexIdsCancellationAndResponsesStayIndependent() = runBlocking {
        withTimeout(3000) {
            val frames = Frames(); val transport = MultiplexTransport(testScope, frames)
            try {
                val one = transport.open(testScope, HttpRequest("GET", "/api/events"))
                val two = transport.open(testScope, HttpRequest("GET", "/api/tasks"))
                one.close()
                val seen = mutableListOf<TunnelFrame>()
                while (seen.none { it.type == FrameType.CANCEL }) seen.add(frames.sent.receive())
                assertEquals(listOf(1L, 2L), seen.filter { it.type == FrameType.REQUEST_HEAD }.map { it.streamId })
                assertEquals(1L, seen.single { it.type == FrameType.CANCEL }.streamId)
                frames.received.send(TunnelFrame.responseHead(2, 200, emptyList()))
                frames.received.send(TunnelFrame(FrameType.RESPONSE_BODY, 2, "ok".toByteArray()))
                frames.received.send(TunnelFrame(FrameType.RESPONSE_END, 2))
                assertEquals(200, two.head().status); assertEquals("ok", two.chunks.receive().toString(Charsets.UTF_8))
                assertTrue(two.chunks.receiveCatching().isClosed)
                val three = transport.open(testScope, HttpRequest("GET", "/api/pending"))
                var head: TunnelFrame
                do { head = frames.sent.receive() } while (head.type != FrameType.REQUEST_HEAD)
                assertEquals(3L, head.streamId); three.close()
            } finally { transport.close() }
        }
    }
}
