package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

internal class MemoryStore : LocalStore {
    val data = linkedMapOf<ObjectKey, ByteArray>()
    var failWrites = false
    @Synchronized override fun read(key: ObjectKey) = data[key]?.copyOf()
    @Synchronized override fun write(key: ObjectKey, value: ByteArray) { if (failWrites) fail(FailureKind.STORAGE); data[key] = value.copyOf() }
    @Synchronized override fun delete(key: ObjectKey) { data.remove(key) }
    @Synchronized override fun destroyIdentity() { data.clear() }
}
internal class FakeKeys : DeviceKeys {
    val pairs = linkedMapOf<String, java.security.KeyPair>()
    override fun createP256(): String = "key-${pairs.size}".also { alias ->
        pairs[alias] = KeyPairGenerator.getInstance("EC").run { initialize(ECGenParameterSpec("secp256r1")); generateKeyPair() }
    }
    override fun publicX963(alias: String) = encodeX963(pairs.getValue(alias).public as ECPublicKey)
    override fun signSha256Der(alias: String, message: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
        initSign(pairs.getValue(alias).private); update(message); sign()
    }
    override fun delete(alias: String) { pairs.remove(alias) }
}
internal fun response(status: Int = 200, body: Any? = emptyMap<String, Any?>(), headers: List<Pair<String, String>> = emptyList()) =
    HttpResponse(status, headers, Bytes(Json.encode(body)))
internal class FakeStream(val status: Int = 200, val headers: List<Pair<String, String>> = listOf("Content-Type" to "text/event-stream")) : ResponseStream {
    val input = Channel<ByteArray>(64)
    var closed = false
    override val chunks = input
    override suspend fun head() = ResponseHead(status, headers)
    override fun close() { closed = true; input.close() }
}
internal open class FakeApi : HeyaApi {
    val requests = mutableListOf<Triple<String, String, Any?>>()
    val cursors = mutableListOf<Long?>()
    val stream = FakeStream()
    var handler: suspend (String, String, Any?) -> HttpResponse = { _, path, _ -> when {
        path == "/api/tasks" -> response(body = mapOf("tasks" to emptyList<Any>()))
        path == "/api/pending" -> response(body = mapOf("items" to emptyList<Any>()))
        path.startsWith("/api/history") -> response(body = mapOf("events" to emptyList<Any>()))
        else -> response()
    } }
    override suspend fun raw(scope: HostScope, method: String, path: String, body: Any?): HttpResponse {
        requests.add(Triple(method, path, body)); return handler(method, path, body)
    }
    override suspend fun events(scope: HostScope, cursor: Long?): ResponseStream {
        cursors.add(cursor); stream.input.send("event: hello\ndata: {\"watermark\":10}\n\n".toByteArray()); return stream
    }
    override suspend fun upload(scope: HostScope, bytes: Bytes, mime: String): HttpResponse = response(201, mapOf("id" to "image"))
}
internal val testScope = HostScope("account", "host", 1)
internal fun row(id: Long = 1, title: String = "任务", column: String = "done") = mapOf("id" to id, "title" to title, "status" to "idle", "column" to column)
internal fun approval(id: String = "a") = mapOf("target" to "approval", "id" to id, "eventId" to 1, "approval" to mapOf("summary" to "确认"))
internal suspend fun CoroutineScope.ready(sync: EventSynchronizer): Job {
    val job = launch { sync.run(testScope) }
    withTimeout(3000) { sync.home.first { !it.stale } }
    return job
}
