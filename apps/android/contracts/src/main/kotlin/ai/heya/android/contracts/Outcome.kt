package ai.heya.android.contracts

/** 业务失败作为值返回；协程取消仍向上传播。 */
sealed interface Outcome<out T> {
    data class Success<T>(val value: T) : Outcome<T>
    data class Failed(val failure: Failure) : Outcome<Nothing>
}

enum class FailureKind {
    NETWORK, TIMEOUT, PROTOCOL, UNAUTHORIZED, REVOKED, HOST_OFFLINE, HOST_KEY_CHANGED,
    MAC_LOCKED, STARTING, CONFLICT, STORAGE, CRYPTO_UNAVAILABLE, INVALID, NOT_FOUND,
    PENDING, RATE_LIMITED, TOO_LARGE, BUSY
}
enum class Delivery { NOT_SENT, MAY_HAVE_EXECUTED, CONFIRMED }
data class Failure(val kind: FailureKind, val code: String?, val retryAfterMillis: Long?, val delivery: Delivery, val note: String? = null) {
    // Server explanations are page content, never diagnostic/log output.
    override fun toString(): String = "Failure(kind=$kind, code=$code, retryAfterMillis=$retryAfterMillis, delivery=$delivery)"
}
data class HostScope(val accountId: String, val hostId: String, val identityEpoch: Long)

/** 防止调用方修改已签名内容；日志不泄漏原始字节。 */
class Bytes(value: ByteArray) {
    private val value = value.copyOf()
    fun copy(): ByteArray = value.copyOf()
    override fun equals(other: Any?): Boolean = other is Bytes && value.contentEquals(other.value)
    override fun hashCode(): Int = value.contentHashCode()
    override fun toString(): String = "Bytes(${value.size})"
}
