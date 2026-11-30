package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import java.io.Closeable

internal data class ResponseHead(val status: Int, val headers: List<Pair<String, String>>)
internal interface ResponseStream : Closeable {
    suspend fun head(): ResponseHead
    val chunks: ReceiveChannel<ByteArray>
}
internal interface HostTransport : Closeable { suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream }
internal class MultiplexTransport(
    private val hostScope: HostScope, private val session: FrameSession,
    private val onFailure: (Failure) -> Unit = {}
) : HostTransport {
    private val lifecycle = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private var nextId = 1L
    private var closed = false
    private val streams = linkedMapOf<Long, Stream>()
    private data class Write(val frame: TunnelFrame, val done: CompletableDeferred<Unit>)
    private val writes = Channel<Write>(32, onUndeliveredElement = { it.done.completeExceptionally(EngineException(Failure(FailureKind.NETWORK, "closed", null, Delivery.MAY_HAVE_EXECUTED))) })
    init {
        lifecycle.launch {
            try { for (write in writes) {
                try { session.send(write.frame); write.done.complete(Unit) }
                catch (e: Exception) { write.done.completeExceptionally(e); throw e }
            } } catch (e: Exception) { terminate(e) }
        }
        lifecycle.launch {
            try { while (isActive) dispatch(session.receive()) } catch (e: Exception) { terminate(e) }
        }
    }
    private inner class Stream(val id: Long) : ResponseStream {
        val response = CompletableDeferred<ResponseHead>()
        val body = Channel<ByteArray>(Channel.RENDEZVOUS)
        val buffered = Channel<ByteArray>(Channel.UNLIMITED)
        var queuedBytes = 0
        val delivery = lifecycle.launch {
            try { for (chunk in buffered) {
                body.send(chunk)
                synchronized(lock) { queuedBytes -= chunk.size }
            }; body.close() }
            catch (e: Exception) { body.close(e) }
        }
        var gotHead = false
        var producer: Job? = null
        override suspend fun head(): ResponseHead = response.await()
        override val chunks: ReceiveChannel<ByteArray> = body
        override fun close() { cancelStream(id); delivery.cancel(); buffered.cancel(); body.cancel() }
    }
    override suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream {
        val stream = synchronized(lock) {
            if (closed || scope != hostScope) fail(FailureKind.NETWORK, "stale-scope")
            if (streams.size >= 8) fail(FailureKind.BUSY, "stream-limit")
            if (nextId > 0xffffffffL) fail(FailureKind.NETWORK, "stream-exhausted")
            Stream(nextId++).also { streams[it.id] = it }
        }
        try {
            // One acknowledged frame at a time per request lets other streams interleave upload chunks.
            send(TunnelFrame.requestHead(stream.id, request.method, request.path, request.headers))
            stream.producer = lifecycle.launch {
                try {
                    val bytes = request.body.copy()
                    var at = 0
                    while (at < bytes.size) { val end = minOf(at + 65536, bytes.size); send(TunnelFrame(FrameType.REQUEST_BODY, stream.id, bytes.copyOfRange(at, end))); at = end; yield() }
                    send(TunnelFrame(FrameType.REQUEST_END, stream.id))
                } catch (e: Exception) { if (e !is CancellationException) terminate(e) }
            }
            return stream
        } catch (e: Exception) { stream.close(); throw e }
    }
    private suspend fun send(frame: TunnelFrame) { val done = CompletableDeferred<Unit>(); writes.send(Write(frame, done)); done.await() }
    private fun dispatch(frame: TunnelFrame) = synchronized(lock) {
        val stream = streams[frame.streamId] ?: return@synchronized
        when (frame.type) {
            FrameType.RESPONSE_HEAD -> {
                require(!stream.gotHead)
                val data = json(frame.body); val status = data.long("status").toInt(); require(status in 100..599)
                val headers = data.list("headers").map { raw -> val h = raw as List<*>; require(h.size == 2); (h[0] as String) to (h[1] as String) }
                stream.gotHead = true; stream.response.complete(ResponseHead(status, headers))
            }
            FrameType.RESPONSE_BODY -> {
                require(stream.gotHead)
                val chunk = frame.body
                if (chunk.size > 4 * 1024 * 1024 - stream.queuedBytes) cancelStream(stream.id)
                else if (chunk.isNotEmpty()) { stream.queuedBytes += chunk.size; stream.buffered.trySend(chunk) }
            }
            FrameType.RESPONSE_END -> { require(stream.gotHead); streams.remove(stream.id); stream.buffered.close(); stream.producer?.cancel() }
            FrameType.ERROR -> {
                streams.remove(stream.id); stream.producer?.cancel()
                val failure = EngineException(Failure(FailureKind.NETWORK, "stream-error", null, Delivery.MAY_HAVE_EXECUTED))
                stream.response.completeExceptionally(failure); stream.body.close(failure); stream.buffered.cancel(); stream.delivery.cancel()
            }
            else -> Unit
        }
    }
    private fun cancelStream(id: Long) = synchronized(lock) {
        val stream = streams.remove(id) ?: return@synchronized
        val error = EngineException(Failure(FailureKind.NETWORK, "stream-canceled", null, Delivery.MAY_HAVE_EXECUTED))
        stream.producer?.cancel(); stream.response.completeExceptionally(error); stream.body.close(error); stream.buffered.cancel(); stream.delivery.cancel()
        if (!closed) lifecycle.launch { send(TunnelFrame(FrameType.CANCEL, id)) }
    }
    private fun terminate(error: Exception) {
        val failure = (error as? EngineException)?.failure ?: Failure(FailureKind.NETWORK, null, null, Delivery.MAY_HAVE_EXECUTED)
        val notify = synchronized(lock) { if (closed) false else { shutdown(EngineException(failure)); true } }
        if (notify) onFailure(failure)
    }
    private fun shutdown(error: Exception) {
        closed = true
        streams.values.forEach { it.response.completeExceptionally(error); it.body.close(error) }; streams.clear()
        writes.cancel(); lifecycle.cancel(); session.close()
    }
    override fun close() { synchronized(lock) { if (!closed) shutdown(EngineException(Failure(FailureKind.NETWORK, "closed", null, Delivery.MAY_HAVE_EXECUTED))) } }
}
