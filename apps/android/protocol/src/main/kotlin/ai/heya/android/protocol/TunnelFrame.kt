package ai.heya.android.protocol

import java.nio.ByteBuffer

enum class FrameType(val wire: Int) {
    REQUEST_HEAD(0x10), REQUEST_BODY(0x11), REQUEST_END(0x12), CANCEL(0x13),
    RESPONSE_HEAD(0x20), RESPONSE_BODY(0x21), RESPONSE_END(0x22), ERROR(0x23)
}

/** 保留原始头字段顺序、重复头及正文；不在编码层合并头或改写路径。 */
class TunnelFrame private constructor(val wireType: Int, val streamId: Long, payload: ByteArray) {
    val type: FrameType? get() = FrameType.entries.find { it.wire == wireType }
    constructor(type: FrameType, streamId: Long, payload: ByteArray = byteArrayOf()) : this(type.wire, streamId, payload) { validate() }
    private val bytes = payload.copyOf()
    val body: ByteArray get() = bytes.copyOf()

    private fun validate() {
        require(streamId in 1..0xffffffffL) { "Invalid stream ID" }
        require(bytes.size <= RelayCipher.MAX_FRAME - 22) { "Tunnel frame too large" }
        when (type) {
            FrameType.REQUEST_END, FrameType.RESPONSE_END, FrameType.CANCEL -> require(bytes.isEmpty()) { "End/cancel payload" }
            FrameType.REQUEST_BODY, FrameType.RESPONSE_BODY -> require(bytes.size <= 65536) { "Body chunk too large" }
            else -> Unit
        }
    }

    fun encode(): ByteArray {
        validate(); require(type != null) { "Unknown tunnel frame" }
        return ByteBuffer.allocate(5 + bytes.size).put(wireType.toByte()).putInt(streamId.toInt()).put(bytes).array()
    }

    companion object {
        fun decode(raw: ByteArray): TunnelFrame {
            require(raw.size >= 5) { "Short tunnel frame" }
            val input = ByteBuffer.wrap(raw)
            val tag = input.get().toInt() and 255
            return TunnelFrame(tag, input.int.toLong() and 0xffffffffL, raw.copyOfRange(5, raw.size))
        }

        fun requestHead(streamId: Long, method: String, path: String, headers: List<Pair<String, String>>): TunnelFrame {
            require(path.startsWith('/')) { "Invalid request path" }
            return TunnelFrame(FrameType.REQUEST_HEAD, streamId, Json.encode(linkedMapOf(
                "method" to method, "path" to path, "headers" to headers.map { listOf(it.first, it.second) }
            )))
        }

        fun responseHead(streamId: Long, status: Int, headers: List<Pair<String, String>>): TunnelFrame {
            require(status in 100..599) { "Invalid response status" }
            return TunnelFrame(FrameType.RESPONSE_HEAD, streamId, Json.encode(linkedMapOf(
                "status" to status, "headers" to headers.map { listOf(it.first, it.second) }
            )))
        }
    }
}
