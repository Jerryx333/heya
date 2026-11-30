package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.*
import java.io.Closeable
import java.io.IOException
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class EngineException(val failure: Failure) : IOException(failure.kind.name)
internal fun fail(kind: FailureKind, code: String? = null, delivery: Delivery = Delivery.NOT_SENT): Nothing =
    throw EngineException(Failure(kind, code, null, delivery))
internal suspend fun <T> outcome(block: suspend () -> T): Outcome<T> = try { Outcome.Success(block()) }
catch (e: CancellationException) { throw e }
catch (e: EngineException) { Outcome.Failed(e.failure) }
catch (_: java.net.SocketTimeoutException) { Outcome.Failed(Failure(FailureKind.TIMEOUT, null, null, Delivery.MAY_HAVE_EXECUTED)) }
catch (_: IOException) { Outcome.Failed(Failure(FailureKind.NETWORK, null, null, Delivery.MAY_HAVE_EXECUTED)) }
catch (_: java.security.GeneralSecurityException) { Outcome.Failed(Failure(FailureKind.CRYPTO_UNAVAILABLE, null, null, Delivery.NOT_SENT)) }
catch (_: IllegalArgumentException) { Outcome.Failed(Failure(FailureKind.PROTOCOL, null, null, Delivery.NOT_SENT)) }
internal fun <T> Outcome<T>.get(): T = when (this) { is Outcome.Success -> value; is Outcome.Failed -> throw EngineException(failure) }
internal fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)
internal fun unb64(value: String): ByteArray = Base64.getDecoder().decode(value)
internal fun randomId(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(24).also { SecureRandom().nextBytes(it) })
internal fun Any?.obj(): Map<String, Any?> {
    require(this is Map<*, *> && keys.all { it is String }) { "Expected object" }
    @Suppress("UNCHECKED_CAST") return this as Map<String, Any?>
}
internal fun Map<String, Any?>.str(key: String): String = this[key] as? String ?: throw IllegalArgumentException("Missing string")
internal fun Map<String, Any?>.long(key: String): Long = (this[key] as? Number)?.toLong() ?: throw IllegalArgumentException("Missing integer")
internal fun Map<String, Any?>.list(key: String): List<Any?> = this[key] as? List<*> ?: throw IllegalArgumentException("Missing list")
internal fun json(bytes: ByteArray): Map<String, Any?> = Json.decode(bytes).obj()

/** 取消会关闭正在阻塞的系统 I/O；没有延迟遗留的网络线程。 */
internal suspend fun <T> cancellableIo(block: (register: (Closeable) -> Unit) -> T): T = suspendCancellableCoroutine { cont ->
    val resource = AtomicReference<Closeable?>()
    val worker = CoroutineScope(Dispatchers.IO).launch {
        try {
            val result = block { closeable ->
                resource.set(closeable)
                if (!cont.isActive) { closeable.close(); throw CancellationException() }
            }
            if (cont.isActive) cont.resume(result) else if (result is Closeable) result.close()
        } catch (e: Exception) { if (cont.isActive) cont.resumeWithException(e) }
    }
    cont.invokeOnCancellation {
        runCatching { resource.get()?.close() }
        worker.cancel()
    }
}
