package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import java.io.Closeable

internal interface FrameSession : Closeable {
    suspend fun send(frame: TunnelFrame)
    suspend fun receive(): TunnelFrame
}
internal class EncryptedSession(private val socket: RelaySocket, private val cipher: RelayCipher) : FrameSession {
    override suspend fun send(frame: TunnelFrame) { socket.sendBinary(cipher.encrypt(frame.encode())) }
    override suspend fun receive(): TunnelFrame = when (val message = socket.receive()) {
        is SocketMessage.Binary -> TunnelFrame.decode(cipher.decrypt(message.value))
        is SocketMessage.Text -> {
            val error = json(message.value.toByteArray())
            if (error["code"] == "revoked" || error["t"] == "revoked") fail(FailureKind.REVOKED, "revoked")
            fail(FailureKind.PROTOCOL, "relay-control")
        }
    }
    override fun close() { try { socket.close() } finally { cipher.close() } }
}
internal class RelayDialer(
    private val order: NodeOrder, private val keys: DeviceKeys, private val sockets: SocketFactory,
    private val x25519: X25519Provider, private val pause: suspend (Long) -> Unit = { delay(it) },
    private val monotonic: () -> Long = { System.nanoTime() / 1_000_000 },
    private val firstWait: Long = 4000, private val patientWait: Long = 12000, private val stagger: Long = 250
) {
    suspend fun dial(identity: CloudIdentity, host: Host, reconnect: Boolean): FrameSession {
        var last = Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT)
        val rounds = if (reconnect) listOf(patientWait, patientWait, patientWait) else listOf(firstWait, patientWait)
        for ((round, timeout) in rounds.withIndex()) {
            if (reconnect && round > 0) pause(if (round == 1) 500 else 1500)
            try {
                val (node, result) = raceNodes(order.current(), stagger, pause) { node ->
                    val start = monotonic()
                    while (true) {
                        try {
                            return@raceNodes withTimeout(maxOf(500, timeout - (monotonic() - start))) { attempt(node, identity, host) }
                        } catch (e: EngineException) {
                            if (e.failure.kind != FailureKind.HOST_OFFLINE || round != 0 || monotonic() - start >= minOf(timeout, 6000)) throw e
                            pause(250)
                        } catch (_: TimeoutCancellationException) { fail(FailureKind.TIMEOUT) }
                    }
                    @Suppress("UNREACHABLE_CODE") error("unreachable")
                }
                order.answered(node.id)
                return result
            } catch (e: EngineException) {
                last = e.failure
                if (last.kind in setOf(FailureKind.REVOKED, FailureKind.HOST_KEY_CHANGED)) throw e
            }
        }
        throw EngineException(last)
    }
    private suspend fun attempt(node: CloudNode, identity: CloudIdentity, host: Host): FrameSession {
        val socket = sockets.connect(node.websocket)
        try {
            suspend fun text(): Map<String, Any?> {
                val message = socket.receive() as? SocketMessage.Text ?: fail(FailureKind.PROTOCOL)
                return json(message.value.toByteArray())
            }
            val challenge = text()
            if (challenge["t"] != "challenge") refusal(challenge["code"] as? String)
            val nodeId = challenge["node"] as? String ?: node.id.wire
            require(nodeId == node.id.wire)
            val n = challenge.str("n"); require(n.isNotEmpty())
            val sig = keys.signSha256Der(identity.signingKeyAlias, SigningStrings.challenge(nodeId, n))
            socket.sendText(Json.encode(mapOf("t" to "hello", "v" to 2, "device" to identity.deviceId, "sig" to b64(sig), "host" to host.id)).toString(Charsets.UTF_8))
            val ready = text()
            if (ready["t"] != "ready") refusal(ready["code"] as? String)
            (ready["hosts"] as? List<*>)?.map { it.obj() }?.firstOrNull { it["id"] == host.id }?.get("hostKey")?.let {
                if (!unb64(it as String).contentEquals(host.publicKey.copy())) fail(FailureKind.HOST_KEY_CHANGED)
            }
            RelayHandshake(host.publicKey.copy(), x25519.newEphemeral()).use { handshake ->
                socket.sendBinary(handshake.clientHello)
                val hello = socket.receive() as? SocketMessage.Binary ?: fail(FailureKind.PROTOCOL)
                return EncryptedSession(socket, handshake.finish(hello.value))
            }
        } catch (e: Exception) { socket.close(); throw e }
    }
    private fun refusal(code: String?): Nothing = fail(when (code) {
        "revoked" -> FailureKind.REVOKED
        "host-offline" -> FailureKind.HOST_OFFLINE
        "unauthorized" -> FailureKind.UNAUTHORIZED
        else -> FailureKind.PROTOCOL
    }, code)
}
/** 所有胜负在父协程中顺序决定；取消和输家都交还 Closeable 的所有权。 */
internal suspend fun <T : Closeable> raceNodes(
    nodes: List<CloudNode>, stagger: Long, pause: suspend (Long) -> Unit = { delay(it) }, attempt: suspend (CloudNode) -> T
): Pair<CloudNode, T> = coroutineScope {
    require(nodes.isNotEmpty())
    val results = Channel<Pair<CloudNode, Outcome<T>>>(nodes.size, onUndeliveredElement = { (_, result) -> if (result is Outcome.Success) result.value.close() })
    val jobs = nodes.mapIndexed { index, node -> launch {
        if (index > 0) pause(index * stagger)
        val result = outcome { attempt(node) }
        if (!results.trySend(node to result).isSuccess && result is Outcome.Success) result.value.close()
    } }
    var winner: T? = null
    try {
        var last: Failure? = null
        repeat(nodes.size) {
            val (node, result) = results.receive()
            when (result) {
                is Outcome.Success -> { winner = result.value; ensureActive(); return@coroutineScope node to result.value }
                is Outcome.Failed -> {
                    last = result.failure
                    if (last!!.kind in setOf(FailureKind.REVOKED, FailureKind.HOST_KEY_CHANGED)) throw EngineException(last!!)
                }
            }
        }
        if (last == null) fail(FailureKind.NETWORK)
        throw EngineException(last!!)
    } catch (e: Exception) { winner?.close(); throw e }
    finally { jobs.forEach { it.cancel() }; results.cancel() }
}
