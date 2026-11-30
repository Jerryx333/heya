package ai.heya.android.engine

import ai.heya.android.contracts.*
import kotlinx.coroutines.*
import kotlin.test.*

class SingleSendTest {
    @Test fun acknowledgementStorageFailureDoesNotHideRetryableMessage() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        api.handler = { method, path, body ->
            if (path.endsWith("/messages")) {
                store.failWrites = true
                response(body = mapOf("requestId" to "app:${body.obj().str("clientId")}"))
            } else base(method, path, body)
        }
        val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
        val job = ready(sync)
        try {
            val view = repo.pendingMessages(testScope)
            assertEquals(FailureKind.STORAGE, assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("A"))).failure.kind)
            assertEquals("unknown", view.value.single().stage)
            assertEquals("unknown", MessageOutbox(store).observe(testScope).value.single().stage)
        } finally { store.failWrites = false; job.cancelAndJoin(); repo.close() }
    }

    @Test fun wireLogCountsActualPostAttemptsWithoutMessageOrCredentials() = runBlocking {
        val keys = FakeKeys(); val identity = CloudIdentity("account", "device", keys.createP256())
        val logs = mutableListOf<String>(); var opens = 0
        val transport = object : HostTransport {
            override fun close() {}
            override suspend fun open(scope: HostScope, request: HttpRequest): ResponseStream {
                opens++
                return FakeStream(200, emptyList()).also {
                    it.input.send(ai.heya.android.protocol.Json.encode(mapOf("requestId" to "app:once"))); it.input.close()
                }
            }
        }
        val api = SignedHeyaApi({ identity }, { transport }, RequestSigner(keys), { "en" }, trace = logs::add)
        api.request(testScope, "POST", "/api/tasks/1/messages", mapOf("clientId" to "once", "text" to "PRIVATE-BODY"))
        assertEquals(1, opens)
        assertEquals(listOf("post.begin clientId=once attempt=1", "post.result clientId=once attempt=1 status=200"), logs)
        assertFalse(logs.any { "PRIVATE-BODY" in it || "Authorization" in it || "signature" in it })
    }

    @Test fun processRestartShowsInterruptedPostEvenWithoutConnection() {
        val store = MemoryStore(); val box = MessageOutbox(store)
        val queued = box.enqueue(testScope, 1, MessageDraft("A"))
        box.update(testScope, queued.copy(stage = "sending"))
        assertEquals("sending", box.observe(testScope).value.single().stage)
        val api = FakeApi(); val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
        try {
            val pending = repo.pendingMessages(testScope).value.single()
            assertEquals(queued.clientId, pending.clientId)
            assertEquals("unknown", pending.stage)
        } finally { repo.close() }
    }

    @Test fun unansweredPostTimesOutAndKeepsDurableUnknownMessage() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        api.handler = { method, path, body -> if (path.endsWith("/messages")) awaitCancellation() else base(method, path, body) }
        val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() }, postTimeoutMillis = 20)
        val job = ready(sync)
        try {
            val result = withTimeout(3000) { repo.send(testScope, 1, MessageDraft("A")) }
            assertEquals(FailureKind.TIMEOUT, assertIs<Outcome.Failed>(result).failure.kind)
            val recreated = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
            try { assertEquals("unknown", recreated.pendingMessages(testScope).value.single().stage) }
            finally { recreated.close() }
        } finally { job.cancelAndJoin(); repo.close() }
    }

    @Test fun canceledPostRemainsVisibleAndRetryUsesOriginalId() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        val posted = CompletableDeferred<Unit>(); val sent = mutableListOf<String>(); val logs = mutableListOf<String>()
        api.handler = { method, path, body ->
            if (path.endsWith("/messages")) {
                val id = body.obj().str("clientId"); sent.add(id)
                if (sent.size == 1) { posted.complete(Unit); awaitCancellation() }
                response(body = mapOf("requestId" to "app:$id"))
            } else base(method, path, body)
        }
        val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() }, trace = logs::add)
        val job = ready(sync)
        try {
            val sending = launch { repo.send(testScope, 1, MessageDraft("PRIVATE-BODY")) }
            withTimeout(3000) { posted.await() }; sending.cancelAndJoin()
            val pending = repo.pendingMessages(testScope).value.single()
            assertEquals("unknown", pending.stage)
            repo.retryMessages(testScope).get()
            assertEquals(listOf(pending.clientId, pending.clientId), sent)
            assertFalse(logs.any { "PRIVATE-BODY" in it })
        } finally { job.cancelAndJoin(); repo.close() }
    }

    @Test fun invalidSuccessReceiptStaysRetryableRatherThanSendingForever() = runBlocking {
        for (receipt in listOf(emptyMap<String, Any?>(), mapOf("requestId" to ""))) {
            val store = MemoryStore(); val api = FakeApi(); val base = api.handler
            api.handler = { method, path, body -> if (path.endsWith("/messages")) response(body = receipt) else base(method, path, body) }
            val sync = EventSynchronizer(api, store)
            val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
            val job = ready(sync)
            try {
                assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("A")))
                assertEquals("unknown", repo.pendingMessages(testScope).value.single().stage)
            } finally { job.cancelAndJoin(); repo.close() }
        }
    }

    @Test fun successfulSendThenDrainPostsOnlyOnceWithOriginalClientId() = runBlocking {
        val store = MemoryStore(); val api = FakeApi(); val fallback = api.handler
        val sent = mutableListOf<String>()
        api.handler = { method, path, body ->
            if (path.endsWith("/messages")) {
                val id = body.obj().str("clientId"); sent.add(id)
                assertEquals(id, MessageOutbox(store).all(testScope).single().clientId)
                response(body = mapOf("requestId" to "app:$id"))
            } else fallback(method, path, body)
        }
        val sync = EventSynchronizer(api, store)
        val logs = mutableListOf<String>()
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() }, trace = logs::add)
        val job = ready(sync)
        try {
            val receipt = repo.send(testScope, 1, MessageDraft("A")).get()
            repo.resumeOutbox(testScope); repo.retryMessages(testScope).get()
            assertEquals(listOf(receipt.clientId), sent)
            assertEquals(listOf("message.post clientId=${receipt.clientId}"), logs.filter { it.startsWith("message.post ") })
            assertTrue(logs.contains("message.ack clientId=${receipt.clientId} requestId=${receipt.requestId}"))
            assertTrue(repo.pendingMessages(testScope).value.isEmpty())
        } finally { job.cancelAndJoin(); repo.close() }
    }

    @Test fun sendAndReconnectDrainShareOneEnqueueAndReceipt() = runBlocking {
        val store = MemoryStore()
        val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>()
        val api = FakeApi(); val fallback = api.handler
        val sent = mutableListOf<String>()
        api.handler = { method, path, body ->
            if (path.endsWith("/messages")) {
                val id = body.obj().str("clientId"); sent.add(id)
                if (sent.size == 1) { entered.complete(Unit); release.await() }
                response(body = mapOf("requestId" to "app:$id"))
            } else fallback(method, path, body)
        }
        val sync = EventSynchronizer(api, store)
        val repo = TaskRepository(api, sync, store, ImageResolver { _, _ -> emptyList() })
        val job = ready(sync)
        try {
            // Another task holds the writer; reconnect waits first, then the user sends A.
            val previous = async { repo.send(testScope, 2, MessageDraft("previous")) }
            entered.await()
            val reconnect = launch(start = CoroutineStart.UNDISPATCHED) { repo.resumeOutbox(testScope) }
            val sending = async(start = CoroutineStart.UNDISPATCHED) { repo.send(testScope, 1, MessageDraft("A")) }
            release.complete(Unit)
            val previousReceipt = previous.await().get()
            val receipt = sending.await().get()
            reconnect.join()
            repo.resumeOutbox(testScope); repo.retryMessages(testScope).get()
            assertEquals(listOf(previousReceipt.clientId, receipt.clientId), sent)
            assertNotEquals(previousReceipt.clientId, receipt.clientId)
            assertEquals("app:${receipt.clientId}", receipt.requestId)
            assertTrue(repo.pendingMessages(testScope).value.isEmpty())
            assertTrue(MessageOutbox(store).all(testScope).isEmpty())
        } finally { job.cancelAndJoin(); repo.close() }
    }
}
