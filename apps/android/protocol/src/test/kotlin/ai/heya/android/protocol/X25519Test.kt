package ai.heya.android.protocol

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertFails

internal fun unhex(text: String): ByteArray = text.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
internal fun providers(): List<X25519Provider> = listOf(SystemX25519Provider(), TweetNaClX25519Provider())

class X25519Test {
    // RFC 7748 §5.2 https://www.rfc-editor.org/rfc/rfc7748.txt
    @Test fun rfc7748TwoVectorsBothProviders() {
        val vectors = listOf(
            listOf("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4",
                "e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c",
                "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552"),
            listOf("4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d",
                "e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493",
                "95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957")
        )
        for (provider in providers()) for ((scalar, point, expected) in vectors) {
            assertContentEquals(unhex(expected), provider.scalarMult(unhex(scalar), unhex(point)))
        }
    }

    @Test fun rfc7748ThousandIterationsBothProviders() {
        for (provider in providers()) {
            var k = ByteArray(32).also { it[0] = 9 }
            var u = k.copyOf()
            repeat(1000) { iteration ->
                val next = provider.scalarMult(k, u)
                u = k; k = next
                if (iteration == 0) assertContentEquals(unhex("422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079"), k)
            }
            assertContentEquals(unhex("684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51"), k)
        }
    }

    @Test fun rejectLowOrderWrongLengthAndClosedKeys() {
        for (provider in providers()) {
            assertFails { provider.scalarMult(ByteArray(32), ByteArray(32)) }
            assertFails { provider.scalarMult(ByteArray(31), ByteArray(32)) }
            provider.newEphemeral().use { key ->
                key.close()
                assertFails { key.sharedSecret(key.publicRaw) }
            }
        }
    }

    @Test fun providersAgreeAndMaskHighBit() {
        val system = SystemX25519Provider()
        val portable = TweetNaClX25519Provider()
        repeat(8) { seed ->
            val scalar = ByteArray(32) { (it + seed * 17).toByte() }
            val point = ByteArray(32) { (it * 7 + seed).toByte() }
            assertContentEquals(system.scalarMult(scalar, point), portable.scalarMult(scalar, point))
            val flipped = point.copyOf().also { it[31] = (it[31].toInt() xor 128).toByte() }
            assertContentEquals(portable.scalarMult(scalar, point), portable.scalarMult(scalar, flipped))
        }
    }
}
