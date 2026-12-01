package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.SigningStrings
import java.security.Signature
import javax.crypto.spec.SecretKeySpec
import kotlin.test.*

class SigningStorageTest {
    @Test fun cloudNodesAcceptDefaultsOverrideAndOff() {
        val defaults = mapOf(CloudNodeId.CN to "https://heya.hiyinni.cn", CloudNodeId.INTL to "https://relay.hiyinni.com")
        assertEquals(defaults, CloudNode.configured(defaults).associate { it.id to it.origin })
        val custom = mapOf(CloudNodeId.INTL to "https://self.example.com")
        assertEquals(custom, CloudNode.configured(custom).associate { it.id to it.origin })
        for (id in CloudNodeId.entries) {
            assertTrue(CloudNode.configured(defaults + (id to "off")).isEmpty())
        }
    }

    @Test fun p256PublicEncodingDerAndRequestBytesMatch() {
        val keys = FakeKeys(); val alias = keys.createP256()
        val public = keys.publicX963(alias); assertEquals(65, public.size); assertEquals(4, public[0].toInt())
        val identity = CloudIdentity("a", "device", alias)
        val body = "{\"text\":\"你好\"}".toByteArray()
        val request = HttpRequest("POST", "/api/tasks/1/messages?q=%2F", body = Bytes(body))
        val signed = RequestSigner(keys, { 123L }, { "nonce_nonce_nonce_123" }).heya(identity, request, "zh-Hans")
        body.fill(0)
        val headers = signed.headers.toMap()
        val message = SigningStrings.heya("POST", request.path, "123", "nonce_nonce_nonce_123", signed.body.copy())
        val signature = unb64(headers.getValue("X-Heya-Signature"))
        assertEquals(0x30, signature[0].toInt())
        assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(keys.pairs.getValue(alias).public); update(message); verify(signature) })
        assertEquals("zh-Hans", headers["X-Heya-Lang"])
        assertFalse(signed.body.toString().contains("你好"))
    }
    @Test fun envelopeAuthenticatesTypeScopeObjectVersionAndRandomNonce() {
        val secret = SecretKeySpec(ByteArray(32) { it.toByte() }, "AES")
        val key = ObjectKey("pin", "account/mac", "host")
        val plain = "sensitive test content".toByteArray()
        val first = Envelope.seal(secret, key, plain); val second = Envelope.seal(secret, key, plain)
        assertFalse(first.contentEquals(second)); assertFalse(first.toString(Charsets.UTF_8).contains("sensitive"))
        assertContentEquals(plain, Envelope.open(secret, key, first))
        for (wrong in listOf(key.copy(type = "identity"), key.copy(scope = "other/mac"), key.copy(id = "other"))) assertFails { Envelope.open(secret, wrong, first) }
        assertFails { Envelope.open(secret, key, first.copyOf().also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() }) }
        assertFails { Envelope.open(secret, key, first.copyOf().also { it[3] = 2 }) }
    }
    @Test fun pinMismatchCannotBeReplacedAndNodeOrderMatchesIos() {
        val store = MemoryStore(); val pins = HostPins(store)
        val host = Host("h", "Mac", Bytes(ByteArray(32) { 1 }), true)
        pins.commit("a", host)
        assertFailsWith<EngineException> { pins.commit("a", host.copy(publicKey = Bytes(ByteArray(32) { 2 }))) }
        pins.check("a", host)
        assertEquals(CloudNodeId.CN, NodeOrder.region("US", "Asia/Shanghai"))
        assertEquals(CloudNodeId.CN, NodeOrder.region("CN", "Asia/Jakarta"))
        assertEquals(CloudNodeId.INTL, NodeOrder.region("ID", "Asia/Jakarta"))
        val order = testNodeOrder(region = CloudNodeId.CN); order.answered(CloudNodeId.INTL)
        assertEquals(CloudNodeId.INTL, order.current().first().id)
    }
}
