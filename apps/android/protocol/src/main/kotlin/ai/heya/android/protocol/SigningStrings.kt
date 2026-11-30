package ai.heya.android.protocol

import java.util.Locale

/** 只构造待签字节。路径和正文不重新编码，无末尾换行；P-256 钥匙属于 engine。 */
object SigningStrings {
    fun heya(method: String, rawPath: String, timestamp: String, nonce: String, body: ByteArray = byteArrayOf()): ByteArray =
        lines("heya-app-v1", method.uppercase(Locale.ROOT), rawPath, timestamp, nonce, hex(sha256(body)))

    // 对照 CloudClient.signedString：method 保留调用方原值，与 heya 的 uppercased 不同。
    fun cloud(node: String, method: String, path: String, timestamp: String, nonce: String, body: ByteArray = byteArrayOf()): ByteArray =
        lines("heya-cloud-v1", node, method, path, timestamp, nonce, hex(sha256(body)))

    fun challenge(node: String, challenge: String, role: String = "client"): ByteArray =
        lines("heya-relay-v2", node, challenge, role)

    private fun lines(vararg fields: String): ByteArray {
        require(fields.none { '\n' in it || '\r' in it }) { "Signing field contains newline" }
        return fields.joinToString("\n").toByteArray(Charsets.UTF_8)
    }
}
