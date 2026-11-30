package ai.heya.android.engine

import kotlinx.coroutines.*
import java.security.KeyStore
import java.security.MessageDigest
import javax.net.ssl.*
import kotlin.test.*

/** 仅含离线测试证书，私钥不对应任何服务；不会改变生产信任链。 */
class ReviewTlsTest {
    private fun context(): SSLContext {
        val store = KeyStore.getInstance("PKCS12")
        javaClass.getResourceAsStream("/tls/localhost.p12")!!.use { store.load(it, "test-only".toCharArray()) }
        val km = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, "test-only".toCharArray()) }
        val tm = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return SSLContext.getInstance("TLS").apply { init(km.keyManagers, tm.trustManagers, null) }
    }
    @Test fun selfSignedServerWithWrongHostnameIsRejectedBeforeUpgrade() = runBlocking<Unit> {
        val context = context()
        val server = context.serverSocketFactory.createServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()) as SSLServerSocket
        server.soTimeout = 3000
        val peer = async(Dispatchers.IO) { server.accept().use { socket -> runCatching { (socket as SSLSocket).startHandshake(); socket.inputStream.read() } } }
        try {
            withTimeout(4000) { assertFails { WssSocket.connect("wss://127.0.0.1:${server.localPort}", context.socketFactory) } }
        } finally { server.close(); peer.await() }
    }
    @Test fun postHandshakeDefaultVerifierCanRejectTrustedLocalCertificate() = runBlocking<Unit> {
        val context = context(); val old = HttpsURLConnection.getDefaultHostnameVerifier()
        var verifiedHost: String? = null
        HttpsURLConnection.setDefaultHostnameVerifier { host, _ -> verifiedHost = host; false }
        val server = context.serverSocketFactory.createServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()) as SSLServerSocket
        server.soTimeout = 3000
        val peer = async(Dispatchers.IO) { server.accept().use { socket ->
            (socket as SSLSocket).startHandshake()
            assertEquals(-1, socket.inputStream.read()) // no HTTP upgrade after hostname rejection
        } }
        try {
            withTimeout(4000) { assertFailsWith<SSLPeerUnverifiedException> { WssSocket.connect("wss://localhost:${server.localPort}", context.socketFactory) } }
            assertEquals("localhost", verifiedHost)
        } finally { server.close(); try { peer.await() } finally { HttpsURLConnection.setDefaultHostnameVerifier(old) } }
    }
    @Test fun socketAnswersPingAndEchoesCloseOverLocalTls() = runBlocking<Unit> {
        val context = context(); val old = HttpsURLConnection.getDefaultHostnameVerifier()
        HttpsURLConnection.setDefaultHostnameVerifier { host, session ->
            host == "localhost" && session.peerCertificates.single().type == "X.509"
        }
        val server = context.serverSocketFactory.createServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()) as SSLServerSocket
        server.soTimeout = 3000
        val peer = async(Dispatchers.IO) { server.accept().use { socket ->
            socket.soTimeout = 3000
            val input = socket.inputStream; val output = socket.outputStream
            val request = WssSocket.readHeaders(input)
            val key = request.lineSequence().first { it.startsWith("Sec-WebSocket-Key:") }.substringAfter(':').trim()
            val accept = b64(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            output.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
            output.write(byteArrayOf(0x89.toByte(), 2, 4, 5)); output.flush()
            val pong = WsFrames.read(input, true); assertEquals(10, pong.opcode); assertContentEquals(byteArrayOf(4, 5), pong.payload)
            val ping = WsFrames.read(input, true); assertEquals(9, ping.opcode)
            output.write(byteArrayOf(0x8a.toByte(), ping.payload.size.toByte()) + ping.payload); output.flush()
            output.write(byteArrayOf(0x88.toByte(), 2, 3, 0xe8.toByte())); output.flush()
            val close = WsFrames.read(input, true); assertEquals(8, close.opcode); assertContentEquals(byteArrayOf(3, 0xe8.toByte()), close.payload)
        } }
        try {
            withTimeout(5000) {
                val socket = WssSocket.connect("wss://localhost:${server.localPort}", context.socketFactory, pingIntervalMillis = 500)
                try { assertFailsWith<EngineException> { socket.receive() } } finally { socket.close() }
                peer.await()
            }
        } finally { server.close(); HttpsURLConnection.setDefaultHostnameVerifier(old) }
    }
}
