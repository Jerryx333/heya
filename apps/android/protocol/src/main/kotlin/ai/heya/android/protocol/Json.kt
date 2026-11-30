package ai.heya.android.protocol

import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/** JSON 值为 Map<String, Any?> / List / String / Boolean / Long / BigDecimal / null。 */
object Json {
    const val MAX_BYTES = 1024 * 1024
    private const val MAX_DEPTH = 64

    fun decode(bytes: ByteArray): Any? {
        require(bytes.size <= MAX_BYTES) { "JSON too large" }
        val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
        return Parser(decoder.decode(ByteBuffer.wrap(bytes)).toString()).parse()
    }

    fun encode(value: Any?): ByteArray {
        val out = StringBuilder()
        write(value, out, 0)
        return out.toString().toByteArray(Charsets.UTF_8).also { require(it.size <= MAX_BYTES) { "JSON too large" } }
    }

    private fun write(value: Any?, out: StringBuilder, depth: Int) {
        require(depth <= MAX_DEPTH) { "JSON too deep" }
        when (value) {
            null -> out.append("null")
            is String -> quote(value, out)
            is Boolean, is Byte, is Short, is Int, is Long, is BigDecimal -> out.append(value)
            is Map<*, *> -> {
                out.append('{')
                value.entries.forEachIndexed { index, entry ->
                    require(entry.key is String) { "JSON key must be string" }
                    if (index > 0) out.append(',')
                    quote(entry.key as String, out); out.append(':'); write(entry.value, out, depth + 1)
                }
                out.append('}')
            }
            is List<*> -> {
                out.append('[')
                value.forEachIndexed { index, item -> if (index > 0) out.append(','); write(item, out, depth + 1) }
                out.append(']')
            }
            else -> throw IllegalArgumentException("Unsupported JSON value")
        }
        require(out.length <= MAX_BYTES) { "JSON too large" }
    }

    private fun quote(text: String, out: StringBuilder) {
        out.append('"')
        for (c in text) when (c) {
            '"' -> out.append("\\\"")
            '\\' -> out.append("\\\\")
            '\n' -> out.append("\\n")
            '\r' -> out.append("\\r")
            '\t' -> out.append("\\t")
            else -> if (c < ' ' || c.isSurrogate()) out.append("\\u%04x".format(c.code)) else out.append(c)
        }
        out.append('"')
    }

    private class Parser(private val text: String) {
        private var p = 0
        private fun invalid(): Nothing = throw IllegalArgumentException("Invalid JSON")
        private fun space() { while (p < text.length && text[p] in " \t\r\n") p++ }
        private fun take(c: Char): Boolean = if (p < text.length && text[p] == c) { p++; true } else false
        private fun expect(c: Char) { if (!take(c)) invalid() }

        fun parse(): Any? { val result = value(0); space(); if (p != text.length) invalid(); return result }

        private fun value(depth: Int): Any? {
            if (depth > MAX_DEPTH) invalid()
            space()
            if (p >= text.length) invalid()
            return when (text[p]) {
                '"' -> string()
                '{' -> {
                    p++; space()
                    val result = linkedMapOf<String, Any?>()
                    if (!take('}')) {
                        do {
                            space(); val key = string(); space(); expect(':')
                            if (result.containsKey(key)) invalid()
                            result[key] = value(depth + 1); space()
                        } while (take(','))
                        expect('}')
                    }
                    result
                }
                '[' -> {
                    p++; space()
                    val result = mutableListOf<Any?>()
                    if (!take(']')) {
                        do { result.add(value(depth + 1)); space() } while (take(','))
                        expect(']')
                    }
                    result
                }
                't' -> literal("true", true)
                'f' -> literal("false", false)
                'n' -> literal("null", null)
                else -> number()
            }
        }

        private fun literal(word: String, value: Any?): Any? {
            if (!text.startsWith(word, p)) invalid()
            p += word.length; return value
        }

        private fun number(): Number {
            val start = p
            take('-')
            if (!take('0')) {
                if (p >= text.length || text[p] !in '1'..'9') invalid()
                while (p < text.length && text[p] in '0'..'9') p++
            }
            if (take('.')) digits()
            if (take('e') || take('E')) { if (!take('+')) take('-'); digits() }
            val token = text.substring(start, p)
            return token.toLongOrNull() ?: try { BigDecimal(token) } catch (_: NumberFormatException) { invalid() }
        }

        private fun digits() {
            val start = p
            while (p < text.length && text[p] in '0'..'9') p++
            if (p == start) invalid()
        }

        private fun string(): String {
            expect('"')
            val out = StringBuilder()
            while (p < text.length) {
                val c = text[p++]
                if (c == '"') {
                    var i = 0
                    while (i < out.length) {
                        val ch = out[i++]
                        if (ch.isHighSurrogate()) { if (i == out.length || !out[i++].isLowSurrogate()) invalid() }
                        else if (ch.isLowSurrogate()) invalid()
                    }
                    return out.toString()
                }
                if (c < ' ') invalid()
                if (c != '\\') { out.append(c); continue }
                if (p == text.length) invalid()
                out.append(when (val escaped = text[p++]) {
                    '"', '\\', '/' -> escaped
                    'b' -> '\b'
                    'f' -> '\u000c'
                    'n' -> '\n'
                    'r' -> '\r'
                    't' -> '\t'
                    'u' -> {
                        if (p + 4 > text.length) invalid()
                        val token = text.substring(p, p + 4)
                        if (token.any { it !in "0123456789abcdefABCDEF" }) invalid()
                        p += 4; token.toInt(16).toChar()
                    }
                    else -> invalid()
                })
            }
            invalid()
        }
    }
}
