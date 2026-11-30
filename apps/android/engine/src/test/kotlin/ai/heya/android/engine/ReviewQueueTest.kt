package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.*
import kotlin.test.*

class ReviewQueueTest {
    @get:org.junit.Rule val temporary = org.junit.rules.TemporaryFolder()
    @Test fun rejectedMessageBlocksOnlyItsTaskAndRetryReportsFailure() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        val sent = mutableListOf<String>()
        api.handler = { method, path, body -> if (path.endsWith("/messages")) {
            val text = body.obj().str("text"); sent.add(text)
            if (text == "reject") response(409) else response(body = mapOf("requestId" to text))
        } else base(method, path, body) }
        val sync = EventSynchronizer(api, store); val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
        val job = ready(sync)
        try {
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("reject")))
            val outbox = MessageOutbox(store)
            outbox.enqueue(testScope, 1, MessageDraft("same-task")); outbox.enqueue(testScope, 2, MessageDraft("other-task"))
            assertIs<Outcome.Failed>(repo.retryMessages(testScope))
            assertEquals(listOf("reject", "reject", "other-task"), sent)
            val failed = repo.pendingMessages(testScope).value.first(); assertEquals("rejected", failed.stage)
            repo.discardMessage(failed.clientId).get(); repo.discardMessage(failed.clientId).get()
            repo.retryMessages(testScope).get()
            assertEquals(listOf("reject", "reject", "other-task", "same-task"), sent)
            assertTrue(outbox.all(testScope).isEmpty())
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun uncertainTaskKeepsItsOrderButOtherTaskDrains() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler; val sent = mutableListOf<String>()
        api.handler = { method, path, body -> if (path.endsWith("/messages")) {
            val text = body.obj().str("text"); sent.add(text)
            if (text == "network") fail(FailureKind.NETWORK)
            response(body = mapOf("requestId" to text))
        } else base(method, path, body) }
        val sync = EventSynchronizer(api, store); val job = ready(sync)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
        try {
            val box = MessageOutbox(store)
            box.enqueue(testScope, 1, MessageDraft("network")); box.enqueue(testScope, 1, MessageDraft("later")); box.enqueue(testScope, 2, MessageDraft("other"))
            assertIs<Outcome.Failed>(repo.retryMessages(testScope)); assertEquals(listOf("network", "other"), sent)
            assertEquals(listOf("unknown", "queued"), box.all(testScope).map { it.stage })
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun unknownUploadCanRetryWithNewAttachmentAndStopsAfterThreeAttempts() = runBlocking {
        val store = MemoryStore(); var uploads = 0
        val api = object : FakeApi() {
            override suspend fun upload(scope: HostScope, bytes: Bytes, mime: String): HttpResponse {
                uploads++; if (uploads != 2) fail(FailureKind.NETWORK, delivery = Delivery.MAY_HAVE_EXECUTED)
                return response(201, mapOf("id" to "new-attachment"))
            }
        }
        val sync = EventSynchronizer(api, store); sync.attach(testScope)
        val images = ImageRepository(store, api, sync, AttachmentCache(temporary.newFolder()))
        val image = StagedImage("image", "image/jpeg", 1)
        store.write(ObjectKey("image", testScope.storageScope(), image.localId), byteArrayOf(1))
        assertIs<Outcome.Failed>(outcome { images.resolve(testScope, listOf(image)) })
        assertEquals(listOf("new-attachment"), images.resolve(testScope, listOf(image)))
        assertEquals(listOf("new-attachment"), images.resolve(testScope, listOf(image))); assertEquals(2, uploads)
        store.delete(ObjectKey("upload", testScope.storageScope(), image.localId))
        repeat(3) { assertIs<Outcome.Failed>(outcome { images.resolve(testScope, listOf(image)) }) }
        val exhausted = assertIs<Outcome.Failed>(outcome { images.resolve(testScope, listOf(image)) })
        assertEquals("upload-retry-exhausted", exhausted.failure.code); assertEquals(5, uploads)
    }
    @Test fun resolverExceptionIsPerTaskAndCannotEscapeDrain() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        api.handler = { method, path, body -> if (path.endsWith("/messages")) response(body = mapOf("requestId" to "ok")) else base(method, path, body) }
        val sync = EventSynchronizer(api, store); val job = ready(sync)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> error("decoder failed") })
        try {
            val box = MessageOutbox(store)
            box.enqueue(testScope, 1, MessageDraft("image", listOf(StagedImage("i", "image/jpeg", 1))))
            box.enqueue(testScope, 2, MessageDraft("text"))
            assertEquals(FailureKind.STORAGE, assertIs<Outcome.Failed>(repo.retryMessages(testScope)).failure.kind)
            assertEquals(listOf(1L), box.all(testScope).map { it.task })
        } finally { job.cancelAndJoin(); repo.close() }
    }
    @Test fun busyRetriesOnlyRequestWithRetryAfterAndNoTunnelFailure() = runBlocking {
        val keys = FakeKeys(); val identity = CloudIdentity("account", "d", keys.createP256())
        var opens = 0; var closed = false; val pauses = mutableListOf<Long>()
        val transport = object : HostTransport {
            override fun close() { closed = true }
            override suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream {
                opens++
                return FakeStream(if (opens < 3) 503 else 200, listOf("Retry-After" to "2")).also {
                    it.input.send(Json.encode(if (opens < 3) mapOf("error" to "busy") else mapOf("ok" to true))); it.input.close()
                }
            }
        }
        val api = SignedHeyaApi({ identity }, { transport }, RequestSigner(keys), { "en" }, { _, _ -> error("Must not invalidate tunnel") }, { pauses.add(it) })
        assertEquals(true, api.request(testScope, "POST", "/api/tasks/1/messages")["ok"])
        assertEquals(listOf(2000L, 2000L), pauses); assertEquals(3, opens); assertFalse(closed)
    }
}
