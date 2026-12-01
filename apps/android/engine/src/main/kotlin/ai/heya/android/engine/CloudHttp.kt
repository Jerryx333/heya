package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.SigningStrings
import kotlinx.coroutines.*
import java.io.Closeable
import java.net.URI
import java.util.Locale
import java.util.TimeZone
import javax.net.ssl.HttpsURLConnection

internal data class CloudNode(val id: CloudNodeId, val origin: String) {
    init { val u = URI(origin); require(u.scheme == "https" && u.host != null && u.rawUserInfo == null && u.rawQuery == null && u.rawFragment == null && u.path.isEmpty()) }
    companion object {
        fun configured(origins: Map<CloudNodeId, String>): List<CloudNode> {
            if (origins.values.any { it == "off" }) return emptyList()
            return origins.mapNotNull { (id, origin) -> runCatching { CloudNode(id, origin) }.getOrNull() }
        }
    }
    val websocket get() = origin.replaceFirst("https:", "wss:") + "/v2/client"
}
internal class NodeOrder(
    val nodes: List<CloudNode>,
    private val region: CloudNodeId = region()
) {
    private var last: CloudNodeId? = null
    @Synchronized fun current(): List<CloudNode> = nodes.sortedBy { if (it.id == (last ?: region)) 0 else 1 }
    @Synchronized fun answered(id: CloudNodeId) { last = id }
    fun node(id: CloudNodeId) = nodes.single { it.id == id }
    companion object {
        fun region(country: String = Locale.getDefault().country, zone: String = TimeZone.getDefault().id): CloudNodeId =
            if (country == "CN" || zone in setOf("Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "PRC")) CloudNodeId.CN else CloudNodeId.INTL
    }
}
internal data class HttpRequest(val method: String, val path: String, val headers: List<Pair<String, String>> = emptyList(), val body: Bytes = Bytes(byteArrayOf()))
internal data class HttpResponse(val status: Int, val headers: List<Pair<String, String>>, val body: Bytes) {
    fun header(name: String) = headers.firstOrNull { it.first.equals(name, true) }?.second
    fun objectBody(): Map<String, Any?> = if (body.copy().isEmpty()) emptyMap() else json(body.copy())
}
internal fun interface CloudHttp { suspend fun execute(node: CloudNode, request: HttpRequest): HttpResponse }
internal class UrlConnectionCloudHttp : CloudHttp {
    override suspend fun execute(node: CloudNode, request: HttpRequest): HttpResponse = cancellableIo { register ->
        require(request.path.startsWith("/v1/") && !request.path.contains('#'))
        val connection = URI(node.origin + request.path).toURL().openConnection() as HttpsURLConnection
        register(Closeable { connection.disconnect() })
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 4_000; connection.readTimeout = 4_000
            connection.requestMethod = request.method
            request.headers.forEach { connection.addRequestProperty(it.first, it.second) }
            val body = request.body.copy()
            if (body.isNotEmpty()) {
                connection.doOutput = true; connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            val headers = connection.headerFields.entries.filter { it.key != null }.flatMap { (k, values) -> values.map { k to it } }
            val source = if (status >= 400) connection.errorStream else connection.inputStream
            val bytes = source?.use {
                val buffer = java.io.ByteArrayOutputStream(); val chunk = ByteArray(8192)
                while (true) { val count = it.read(chunk); if (count < 0) break; require(count <= 1024 * 1024 - buffer.size()); buffer.write(chunk, 0, count) }
                buffer.toByteArray()
            } ?: byteArrayOf()
            require(bytes.size <= 1024 * 1024)
            HttpResponse(status, headers, Bytes(bytes))
        } finally { connection.disconnect() }
    }
}
internal class RequestSigner(private val keys: DeviceKeys, private val clock: () -> Long = System::currentTimeMillis, private val nonce: () -> String = ::randomId) {
    fun heya(identity: CloudIdentity, request: HttpRequest, language: String): HttpRequest = sign(identity, request, "X-Heya", null).let {
        require(language in setOf("zh-Hans", "en"))
        it.copy(headers = it.headers + ("X-Heya-Lang" to language))
    }
    fun cloud(identity: CloudIdentity, node: CloudNodeId, request: HttpRequest): HttpRequest = sign(identity, request, "X-Heya", node)
    private fun sign(identity: CloudIdentity, request: HttpRequest, prefix: String, node: CloudNodeId?): HttpRequest {
        require(request.headers.none { it.first.startsWith("X-Heya-", true) || it.first.startsWith("X-Heya-", true) })
        val timestamp = clock().toString(); val nonce = nonce()
        val message = if (node == null) SigningStrings.heya(request.method, request.path, timestamp, nonce, request.body.copy())
            else SigningStrings.cloud(node.wire, request.method, request.path, timestamp, nonce, request.body.copy())
        val headers = listOf("$prefix-Device" to identity.deviceId, "$prefix-Timestamp" to timestamp,
            "$prefix-Nonce" to nonce, "$prefix-Signature" to b64(keys.signSha256Der(identity.signingKeyAlias, message)))
        return request.copy(headers = request.headers + headers)
    }
}
internal fun HttpResponse.failure(): Failure {
    val code = runCatching { objectBody()["error"] as? String }.getOrNull()
    val kind = when {
        code in setOf("account-removed", "account-offline", "account-unjoined") -> FailureKind.MAC_LOCKED
        code in setOf("revoked", "key-revoked") -> FailureKind.REVOKED
        status == 401 -> FailureKind.UNAUTHORIZED
        code == "host-offline" -> FailureKind.HOST_OFFLINE
        status == 503 && code == "starting" -> FailureKind.STARTING
        status == 503 && code == "busy" -> FailureKind.BUSY
        status == 409 -> FailureKind.CONFLICT
        status == 404 -> FailureKind.NOT_FOUND
        status == 413 -> FailureKind.TOO_LARGE
        status == 429 -> FailureKind.RATE_LIMITED
        code == "pending" -> FailureKind.PENDING
        status == 400 || status == 410 -> FailureKind.INVALID
        else -> FailureKind.PROTOCOL
    }
    return Failure(kind, code, header("Retry-After")?.toLongOrNull()?.coerceIn(0, 3600)?.times(1000),
        if (status < 500 || kind == FailureKind.STARTING) Delivery.NOT_SENT else Delivery.MAY_HAVE_EXECUTED)
}
internal class CloudClient(val order: NodeOrder, private val http: CloudHttp, private val signer: RequestSigner,
    private val timeoutMillis: Long = 4000) {
    private suspend fun timed(node: CloudNode, request: HttpRequest): HttpResponse = try {
        withTimeout(timeoutMillis) { http.execute(node, request) }
    } catch (_: TimeoutCancellationException) {
        currentCoroutineContext().ensureActive()
        fail(FailureKind.TIMEOUT, delivery = Delivery.MAY_HAVE_EXECUTED)
    }
    suspend fun pinned(node: CloudNodeId, request: HttpRequest): HttpResponse {
        val response = timed(order.node(node), request)
        if (response.status in 200..299) order.answered(node)
        return response
    }
    suspend fun failover(request: (CloudNodeId) -> HttpRequest): Pair<CloudNodeId, HttpResponse> {
        var last: Outcome<HttpResponse> = Outcome.Failed(Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT))
        for (node in order.current()) {
            last = outcome { timed(node, request(node.id)) }
            when (val result = last) {
                is Outcome.Success -> {
                    if (result.value.status !in setOf(502, 503, 504) && !(result.value.status == 401 && result.value.failure().code == "unauthorized")) {
                        if (result.value.status in 200..299) order.answered(node.id)
                        return node.id to result.value
                    }
                    last = Outcome.Failed(result.value.failure())
                }
                is Outcome.Failed -> if (result.failure.kind !in setOf(FailureKind.NETWORK, FailureKind.TIMEOUT)) throw EngineException(result.failure)
            }
        }
        throw EngineException((last as Outcome.Failed).failure)
    }
    suspend fun signed(identity: CloudIdentity, request: HttpRequest): HttpResponse {
        val response = failover { signer.cloud(identity, it, request) }.second
        if (response.status !in 200..299) throw EngineException(response.failure())
        return response
    }
}
