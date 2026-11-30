package ai.heya.android.engine

import ai.heya.android.contracts.FailureKind
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.Closeable
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.URI
import java.security.MessageDigest
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

internal interface RelaySocket : Closeable {
    suspend fun sendText(value: String)
    suspend fun sendBinary(value: ByteArray)
    suspend fun receive(): SocketMessage
}
internal fun interface SocketFactory { suspend fun connect(url: String): RelaySocket }
internal class WssSocket private constructor(private val socket: SSLSocket, private val pingIntervalMillis: Long = 25_000) : RelaySocket {
    private val input = socket.inputStream.buffered()
    private val output = socket.outputStream
    private val writes = Mutex()
    private val reads = Mutex()
    private val assembler = WsAssembler()
    private val lifecycle = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var awaiting: ByteArray? = null
    init {
        lifecycle.launch {
            try {
                while (isActive) {
                    delay(pingIntervalMillis)
                    if (awaiting != null) { close(); break }
                    val ping = randomId().toByteArray(); awaiting = ping
                    send(9, ping)
                }
            } catch (_: Exception) { close() }
        }
    }
    override suspend fun sendText(value: String) = send(1, value.toByteArray(Charsets.UTF_8))
    override suspend fun sendBinary(value: ByteArray) = send(2, value)
    private suspend fun send(opcode: Int, bytes: ByteArray) {
        try {
            withTimeout(30_000) { writes.withLock {
                cancellableIo { register -> register(socket); output.write(WsFrames.encode(opcode, bytes)); output.flush() }
            } }
        } catch (_: TimeoutCancellationException) { close(); fail(FailureKind.TIMEOUT, "socket-write", ai.heya.android.contracts.Delivery.MAY_HAVE_EXECUTED) }
    }
    override suspend fun receive(): SocketMessage = reads.withLock {
        try {
            while (true) {
                val frame = cancellableIo { register -> register(socket); WsFrames.read(input) }
                when (frame.opcode) {
                    8 -> { send(8, frame.payload); close(); fail(FailureKind.NETWORK, "closed") }
                    9 -> send(10, frame.payload)
                    10 -> if (awaiting?.contentEquals(frame.payload) == true) awaiting = null
                    else -> assembler.accept(frame)?.let { return@withLock it }
                }
            }
            @Suppress("UNREACHABLE_CODE") error("unreachable")
        } catch (e: Exception) { close(); throw e }
    }
    override fun close() { lifecycle.cancel(); socket.close() }
    companion object : SocketFactory {
        override suspend fun connect(url: String): RelaySocket = connect(url, SSLSocketFactory.getDefault() as SSLSocketFactory)
        internal suspend fun connect(url: String, factory: SSLSocketFactory, pingIntervalMillis: Long = 25_000): RelaySocket = cancellableIo { register ->
            val uri = URI(url)
            require(uri.scheme == "wss" && uri.host != null && uri.rawUserInfo == null && uri.rawFragment == null)
            val socket = factory.createSocket() as SSLSocket
            register(socket)
            try {
                socket.sslParameters = socket.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS"; serverNames = listOf(SNIHostName(uri.host)) }
                socket.connect(InetSocketAddress(uri.host, if (uri.port < 0) 443 else uri.port), 12_000)
                socket.soTimeout = 30_000
                socket.startHandshake()
                if (!javax.net.ssl.HttpsURLConnection.getDefaultHostnameVerifier().verify(uri.host, socket.session))
                    throw javax.net.ssl.SSLPeerUnverifiedException("Hostname verification failed")
                val key = b64(ByteArray(16).also { java.security.SecureRandom().nextBytes(it) })
                val path = uri.rawPath.ifEmpty { "/" } + (uri.rawQuery?.let { "?$it" } ?: "")
                val host = uri.host + if (uri.port < 0 || uri.port == 443) "" else ":${uri.port}"
                val request = "GET $path HTTP/1.1\r\nHost: $host\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\n\r\n"
                socket.outputStream.write(request.toByteArray(Charsets.US_ASCII)); socket.outputStream.flush()
                // Read exactly through CRLFCRLF: do not discard the first frame in a buffered handshake reader.
                verifyUpgrade(readHeaders(socket.inputStream), key)
                WssSocket(socket, pingIntervalMillis)
            } catch (e: Exception) { socket.close(); throw e }
        }
        internal fun readHeaders(input: InputStream): String {
            val bytes = java.io.ByteArrayOutputStream()
            var tail = 0
            while (bytes.size() < 16384) {
                val b = input.read(); if (b < 0) throw java.io.EOFException()
                require(b in 0..127); bytes.write(b); tail = (tail shl 8) or b
                if (tail == 0x0d0a0d0a) return bytes.toString("US-ASCII")
            }
            throw IllegalArgumentException("WebSocket headers too large")
        }
        internal fun verifyUpgrade(headers: String, key: String) {
            val lines = headers.split("\r\n")
            require(lines.first().matches(Regex("HTTP/1\\.1 101(?: .*)?")))
            val fields = linkedMapOf<String, MutableList<String>>()
            lines.drop(1).filter { it.isNotEmpty() }.forEach {
                require(!it.startsWith(' ') && !it.startsWith('\t'))
                val at = it.indexOf(':'); require(at > 0)
                fields.getOrPut(it.substring(0, at).lowercase(java.util.Locale.ROOT)) { mutableListOf() }.add(it.substring(at + 1).trim())
            }
            fun tokens(name: String) = fields[name].orEmpty().flatMap { it.split(',').map { token -> token.trim().lowercase(java.util.Locale.ROOT) } }
            require("websocket" in tokens("upgrade") && "upgrade" in tokens("connection"))
            val expected = b64(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII)))
            require(fields["sec-websocket-accept"] == listOf(expected))
            require("sec-websocket-extensions" !in fields && "sec-websocket-protocol" !in fields)
        }
    }
}
