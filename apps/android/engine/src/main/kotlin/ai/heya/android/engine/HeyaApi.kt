package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.delay
import java.io.ByteArrayOutputStream

internal interface HeyaApi {
    suspend fun raw(scope: HostScope, method: String, path: String, body: Any? = null): HttpResponse
    suspend fun events(scope: HostScope, cursor: Long?): ResponseStream
    suspend fun upload(scope: HostScope, bytes: Bytes, mime: String): HttpResponse
    suspend fun request(scope: HostScope, method: String, path: String, body: Any? = null): Map<String, Any?> {
        val response = raw(scope, method, path, body)
        if (response.status !in 200..299) {
            val failure = response.failure()
            // Only the task reopen contract exposes a user-facing reason; other error bodies stay private.
            val note = if (method == "POST" && Regex("/api/tasks/[0-9]+/reopen").matches(path)
                && response.status == 409 && failure.code == "task-state")
                runCatching { response.objectBody()["note"] as? String }.getOrNull()?.takeIf { it.isNotBlank() } else null
            throw EngineException(failure.copy(note = note))
        }
        return try { response.objectBody() } catch (_: IllegalArgumentException) {
            fail(FailureKind.PROTOCOL, "response-json", Delivery.MAY_HAVE_EXECUTED)
        }
    }
}
internal class SignedHeyaApi(
    private val identity: () -> CloudIdentity?, private val transport: (HostScope) -> HostTransport,
    private val signer: RequestSigner, private val language: () -> String,
    private val onFailure: (HostScope, Failure) -> Unit = { _, _ -> }, private val pause: suspend (Long) -> Unit = { delay(it) },
    private val trace: (String) -> Unit = {}
) : HeyaApi {
    override suspend fun raw(scope: HostScope, method: String, path: String, body: Any?): HttpResponse {
        val bytes = Bytes(if (body == null) byteArrayOf() else Json.encode(body))
        val headers = if (method == "GET" && ATTACHMENT_PATH.matches(path)) listOf("Accept" to "image/*")
            else listOf("Content-Type" to "application/json")
        val request = HttpRequest(method, path, headers, bytes)
        return execute(scope, request)
    }
    override suspend fun upload(scope: HostScope, bytes: Bytes, mime: String): HttpResponse = execute(scope,
        HttpRequest("POST", "/api/attachments", listOf("Content-Type" to mime, "Content-Length" to bytes.copy().size.toString()), bytes))
    private suspend fun execute(scope: HostScope, request: HttpRequest): HttpResponse {
        val clientId = if (request.method == "POST" && Regex("/api/tasks/[0-9]+/messages").matches(request.path))
            runCatching { json(request.body.copy())["clientId"] as? String }.getOrNull()
                ?.takeIf { Regex("[A-Za-z0-9_-]{1,80}").matches(it) } else null
        repeat(3) { attempt ->
            clientId?.let { trace("post.begin clientId=$it attempt=${attempt + 1}") }
            val stream = open(scope, request)
            val response = try {
                val head = stream.head(); val collected = ByteArrayOutputStream()
                val image = request.method == "GET" && ATTACHMENT_PATH.matches(request.path) && head.status == 200
                val limit = if (image) MAX_IMAGE_BYTES else 1024 * 1024
                if (image) {
                    val mime = head.headers.firstOrNull { it.first.equals("Content-Type", true) }?.second?.substringBefore(';')?.trim()?.lowercase()
                    if (mime !in IMAGE_MIMES) fail(FailureKind.PROTOCOL, "image-mime")
                    head.headers.firstOrNull { it.first.equals("Content-Length", true) }?.second?.let {
                        val size = it.toLongOrNull() ?: fail(FailureKind.PROTOCOL, "image-size")
                        if (size !in 1..limit.toLong()) fail(FailureKind.TOO_LARGE, "image-size")
                    }
                }
                for (chunk in stream.chunks) { if (chunk.size > limit - collected.size()) fail(FailureKind.TOO_LARGE); collected.write(chunk) }
                HttpResponse(head.status, head.headers, Bytes(collected.toByteArray()))
            } finally { stream.close() }
            clientId?.let { trace("post.result clientId=$it attempt=${attempt + 1} status=${response.status}") }
            if (response.status in 200..299) return response
            val failure = response.failure()
            if (failure.kind in setOf(FailureKind.STARTING, FailureKind.BUSY) && attempt < 2) { pause(failure.retryAfterMillis ?: (1000L shl attempt)); return@repeat }
            onFailure(scope, failure)
            return response
        }
        error("unreachable")
    }
    private suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream {
        require(request.path.startsWith("/api/") && !request.path.contains('#'))
        val current = identity() ?: fail(FailureKind.UNAUTHORIZED)
        if (current.accountId != scope.accountId) fail(FailureKind.UNAUTHORIZED, "stale-scope")
        return transport(scope).open(scope, signer.heya(current, request, language()))
    }
    override suspend fun events(scope: HostScope, cursor: Long?): ResponseStream {
        val headers = listOf("Accept" to "text/event-stream") + if (cursor != null) listOf("Last-Event-ID" to cursor.toString()) else emptyList()
        val stream = open(scope, HttpRequest("GET", "/api/events", headers))
        try {
            val head = stream.head()
            if (head.status !in 200..299) {
                val collected = ByteArrayOutputStream()
                for (chunk in stream.chunks) { require(collected.size() + chunk.size <= 65536); collected.write(chunk) }
                val failure = HttpResponse(head.status, head.headers, Bytes(collected.toByteArray())).failure()
                onFailure(scope, failure); throw EngineException(failure)
            }
            require(head.headers.any { it.first.equals("Content-Type", true) && it.second.substringBefore(';').trim() == "text/event-stream" })
            return stream
        } catch (e: Exception) { stream.close(); throw e }
    }
}
