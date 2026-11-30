package ai.heya.android.protocol

import java.io.ByteArrayOutputStream

sealed interface SseItem
data class SseEvent(val event: String, val data: String, val id: String?) : SseItem
data class Comment(val text: String) : SseItem

/** 按行累积原始字节，因此 UTF-8 可跨任意 feed 分块。单个连接拥有一个实例。 */
class SseParser(private val maxEventBytes: Int = 1024 * 1024) {
    private val line = ByteArrayOutputStream()
    private val data = StringBuilder()
    private var type = ""
    private var blockId: String? = null
    private var afterCr = false
    private var firstLine = true
    private var ended = false
    private var dataBytes = 0
    var lastEventId: String = ""
        private set
    var retryMillis: Long? = null
        private set

    init { require(maxEventBytes > 0) }

    fun feed(chunk: ByteArray): List<SseItem> {
        check(!ended) { "SSE stream ended" }
        val result = mutableListOf<SseItem>()
        try {
            for (byte in chunk) {
                val b = byte.toInt() and 255
                if (afterCr) { afterCr = false; if (b == 10) continue }
                if (b == 10 || b == 13) {
                    consume(result)
                    afterCr = b == 13
                } else {
                    require(line.size() < maxEventBytes) { "SSE line too large" }
                    line.write(b)
                }
            }
            return result
        } catch (e: Exception) { end(); throw e }
    }

    /** EOF 不补出未以空行结束的事件；连接重建时创建新 parser。 */
    fun end() { ended = true; line.reset(); data.setLength(0); type = ""; blockId = null; dataBytes = 0 }

    private fun consume(result: MutableList<SseItem>) {
        var text = Charsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
            .decode(java.nio.ByteBuffer.wrap(line.toByteArray())).toString()
        line.reset()
        if (firstLine) { firstLine = false; text = text.removePrefix("\uFEFF") }
        if (text.isEmpty()) {
            if (data.isNotEmpty()) result.add(SseEvent(type.ifEmpty { "message" }, data.substring(0, data.length - 1), blockId))
            data.setLength(0); type = ""; blockId = null; dataBytes = 0
            return
        }
        if (text.startsWith(':')) { result.add(Comment(text.substring(1).removePrefix(" "))); return }
        val colon = text.indexOf(':')
        val field = if (colon < 0) text else text.substring(0, colon)
        val value = if (colon < 0) "" else text.substring(colon + 1).removePrefix(" ")
        when (field) {
            "data" -> {
                val size = value.toByteArray(Charsets.UTF_8).size + 1
                require(size <= maxEventBytes - dataBytes) { "SSE event too large" }
                dataBytes += size; data.append(value).append('\n')
            }
            "event" -> type = value
            "id" -> if ('\u0000' !in value) { lastEventId = value; blockId = value }
            "retry" -> if (value.isNotEmpty() && value.all { it in '0'..'9' }) value.toLongOrNull()?.let { retryMillis = it }
        }
    }
}
