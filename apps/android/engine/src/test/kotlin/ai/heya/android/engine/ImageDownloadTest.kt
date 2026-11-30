package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.SigningStrings
import kotlinx.coroutines.*
import java.security.Signature
import kotlin.test.*

class ImageDownloadTest {
    @get:org.junit.Rule val temporary = org.junit.rules.TemporaryFolder()
    private val id = "a".repeat(32)
    private fun png(size: Int = 32) = ByteArray(size).also {
        byteArrayOf(137.toByte(), 80, 78, 71, 13, 10, 26, 10).copyInto(it)
    }
    private fun attachment(bytes: ByteArray = png(), name: String = id) = Attachment(name, "image/png", bytes.size.toLong())
    private fun imageResponse(bytes: ByteArray = png(), mime: String = "image/png", length: String? = bytes.size.toString()) =
        HttpResponse(200, listOf("content-type" to mime) + if (length == null) emptyList() else listOf("Content-Length" to length), Bytes(bytes))

    @Test fun repositoryLoadsAndReusesDiskCacheAcrossConnectionGenerations() = runBlocking {
        val folder = temporary.newFolder(); val store = MemoryStore(); val api = FakeApi()
        api.handler = { _, _, _ -> imageResponse() }
        val sync = EventSynchronizer(api, store); sync.attach(testScope)
        val images = ImageRepository(store, api, sync, AttachmentCache(folder))
        assertContentEquals(png(), images.load(testScope, attachment()).get().copy())
        assertEquals(listOf(Triple<String, String, Any?>("GET", "/api/attachments/$id", null)), api.requests)
        val next = testScope.copy(identityEpoch = 2)
        sync.attach(next)
        val recreated = ImageRepository(store, api, sync, AttachmentCache(folder))
        assertContentEquals(png(), recreated.load(next, attachment()).get().copy())
        assertEquals(1, api.requests.size)
        for (other in listOf(next.copy(hostId = "other"), next.copy(accountId = "other"))) {
            sync.attach(other); recreated.load(other, attachment()).get()
        }
        assertEquals(3, api.requests.size)
        recreated.clearCache(); assertTrue(folder.listFiles()!!.isEmpty())
    }

    @Test fun rejectsBadMetadataMimeLengthSignatureAndHttpFailuresWithoutCaching() = runBlocking {
        val folder = temporary.newFolder(); val store = MemoryStore(); val api = FakeApi()
        val sync = EventSynchronizer(api, store); sync.attach(testScope)
        val images = ImageRepository(store, api, sync, AttachmentCache(folder))
        for (invalid in listOf(attachment().copy(id = "../tasks"), attachment().copy(mime = "text/html"),
            attachment().copy(size = 0), attachment().copy(size = MAX_IMAGE_BYTES + 1L))) {
            assertIs<Outcome.Failed>(images.load(testScope, invalid))
        }
        assertTrue(api.requests.isEmpty())
        for (bad in listOf(imageResponse(mime = "image/jpeg"), imageResponse(length = "33"),
            imageResponse(length = "invalid"), imageResponse(ByteArray(32)), imageResponse(png(33)),
            imageResponse(png(MAX_IMAGE_BYTES + 1)), response(404), response(403, mapOf("error" to "pending")))) {
            api.handler = { _, _, _ -> bad }
            assertIs<Outcome.Failed>(images.load(testScope, attachment()))
            assertTrue(folder.listFiles()!!.isEmpty())
        }
        api.handler = { _, _, _ -> imageResponse(mime = "image/png; charset=binary", length = null) }
        images.load(testScope, attachment()).get()
        folder.listFiles()!!.single().writeBytes(ByteArray(32))
        images.load(testScope, attachment()).get() // Corrupt cache is refetched.
        assertContentEquals(png(), folder.listFiles()!!.single().readBytes())
    }

    @Test fun lateResponseAndCancellationNeverPopulateCache() = runBlocking {
        val folder = temporary.newFolder(); val store = MemoryStore(); val api = FakeApi()
        val sync = EventSynchronizer(api, store); sync.attach(testScope)
        val images = ImageRepository(store, api, sync, AttachmentCache(folder))
        api.handler = { _, _, _ -> sync.clear(); imageResponse() }
        assertIs<Outcome.Failed>(images.load(testScope, attachment()))
        assertTrue(folder.listFiles()!!.isEmpty())
        sync.attach(testScope)
        val started = CompletableDeferred<Unit>()
        api.handler = { _, _, _ -> started.complete(Unit); awaitCancellation() }
        val job = launch { images.load(testScope, attachment()); error("Cancellation swallowed") }
        started.await(); job.cancelAndJoin()
        assertTrue(folder.listFiles()!!.isEmpty())
    }

    @Test fun diskLruTouchesReadsSurvivesRecreationAndEnforcesFiftyMiB() {
        val folder = temporary.newFolder(); val cache = AttachmentCache(folder, 64)
        val a = attachment(); val b = attachment(name = "b".repeat(32)); val c = attachment(name = "c".repeat(32))
        cache.write(testScope, a, png()); cache.write(testScope, b, png())
        cache.read(testScope, a)
        val recreated = AttachmentCache(folder, 64)
        recreated.write(testScope, c, png())
        assertNull(recreated.read(testScope, b)); assertNotNull(recreated.read(testScope, a)); assertNotNull(recreated.read(testScope, c))
        recreated.clear()
        val full = AttachmentCache(folder); val bytes = png(MAX_IMAGE_BYTES)
        repeat(7) { index -> full.write(testScope, attachment(bytes, index.toString().padStart(32, '0')), bytes) }
        assertEquals(6, folder.listFiles()!!.size)
        assertTrue(folder.listFiles()!!.sumOf { it.length() } <= 50L * 1024 * 1024)
        assertNull(full.read(testScope, attachment(bytes, "0".repeat(32))))
    }

    @Test fun fileHeadersMatchAllFourSupportedMimes() {
        val cases = listOf("image/png" to png(), "image/jpeg" to byteArrayOf(-1, -40, -1, 0),
            "image/gif" to "GIF89a".toByteArray(), "image/webp" to "RIFF0000WEBP".toByteArray())
        for ((mime, bytes) in cases) {
            assertTrue(validImage(bytes, Attachment(id, mime, bytes.size.toLong())))
            assertFalse(validImage(bytes, Attachment(id, "text/html", bytes.size.toLong())))
        }
    }

    @Test fun signedTunnelGetAllowsImagesAboveOneMiBButBoundsStreamsAndClosesThem() = runBlocking {
        val keys = FakeKeys(); val identity = CloudIdentity("account", "device", keys.createP256())
        var payload = png(2 * 1024 * 1024)
        var headers = listOf("Content-Type" to "image/png")
        var last: FakeStream? = null
        var request: HttpRequest? = null
        val transport = object : HostTransport {
            override fun close() {}
            override suspend fun open(scope: HostScope, value: HttpRequest): ResponseStream {
                request = value
                return FakeStream(200, headers).also { stream ->
                    last = stream
                    var at = 0
                    while (at < payload.size) {
                        val end = minOf(at + 1024 * 1024, payload.size)
                        stream.input.send(payload.copyOfRange(at, end)); at = end
                    }
                    stream.input.close()
                }
            }
        }
        val api = SignedHeyaApi({ identity }, { transport }, RequestSigner(keys, { 123 }, { "image-download-nonce" }), { "zh-Hans" })
        val path = "/api/attachments/$id"
        assertContentEquals(payload, api.raw(testScope, "GET", path).body.copy())
        assertTrue(last!!.closed)
        val sent = request!!; val signed = sent.headers.toMap()
        assertEquals(path, sent.path); assertEquals("image/*", signed["Accept"])
        assertEquals("zh-Hans", signed["X-Heya-Lang"])
        assertTrue(Signature.getInstance("SHA256withECDSA").run {
            initVerify(keys.pairs.getValue(identity.signingKeyAlias).public)
            update(SigningStrings.heya("GET", path, "123", "image-download-nonce", byteArrayOf()))
            verify(unb64(signed.getValue("X-Heya-Signature")))
        })
        assertEquals(FailureKind.TOO_LARGE, assertIs<Outcome.Failed>(outcome { api.raw(testScope, "GET", "/api/tasks") }).failure.kind)
        payload = png(MAX_IMAGE_BYTES)
        assertEquals(MAX_IMAGE_BYTES, api.raw(testScope, "GET", path).body.copy().size)
        payload = png(MAX_IMAGE_BYTES + 1)
        assertEquals(FailureKind.TOO_LARGE, assertIs<Outcome.Failed>(outcome { api.raw(testScope, "GET", path) }).failure.kind)
        assertTrue(last!!.closed)
        payload = png(); headers = listOf("Content-Type" to "text/html")
        assertIs<Outcome.Failed>(outcome { api.raw(testScope, "GET", path) }); assertTrue(last!!.closed)
        headers = listOf("Content-Type" to "image/png", "Content-Length" to (MAX_IMAGE_BYTES + 1L).toString())
        assertIs<Outcome.Failed>(outcome { api.raw(testScope, "GET", path) }); assertTrue(last!!.closed)
    }
}
