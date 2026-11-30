package ai.heya.android.engine

import ai.heya.android.contracts.*
import kotlinx.coroutines.*
import kotlin.test.*

class Review98QueueTest {
    @get:org.junit.Rule val temporary = org.junit.rules.TemporaryFolder()
    private suspend fun CoroutineScope.queueTest(block: suspend (TaskRepository, MessageOutbox, MutableList<String>, FakeApi) -> Unit) {
        val store = MemoryStore(); val api = FakeApi(); val base = api.handler
        val sent = mutableListOf<String>()
        api.handler = { method, path, body -> if (path.endsWith("/messages")) {
            sent.add(body.obj().str("text")); response(body = mapOf("requestId" to "ok"))
        } else base(method, path, body) }
        val sync = EventSynchronizer(api, store); val job = ready(sync)
        val repo = TaskRepository(api, sync, store, ImageRepository(store, api, sync, AttachmentCache(temporary.newFolder())))
        try { block(repo, MessageOutbox(store), sent, api) }
        finally { job.cancelAndJoin(); repo.close() }
    }

    @Test fun missingImageIsRejectedAndDiscardUnblocksTask() = runBlocking {
        queueTest { repo, box, sent, _ ->
            val failure = assertIs<Outcome.Failed>(repo.send(testScope, 1,
                MessageDraft("missing", listOf(StagedImage("gone", "image/jpeg", 3))))).failure
            assertEquals(FailureKind.STORAGE, failure.kind); assertEquals("image-missing", failure.code)
            val missing = box.all(testScope).single()
            assertEquals("rejected", missing.stage)
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("later")))
            assertTrue(sent.isEmpty())
            repo.discardMessage(missing.clientId).get(); repo.discardMessage(missing.clientId).get()
            repo.retryMessages(testScope).get()
            assertEquals(listOf("later"), sent); assertTrue(box.all(testScope).isEmpty())
        }
    }

    @Test fun unknownMessageCanBeDiscardedWithoutReplayingIt() = runBlocking {
        queueTest { repo, box, sent, api ->
            val base = api.handler
            api.handler = { method, path, body ->
                if (path.endsWith("/messages") && body.obj()["text"] == "unknown")
                    fail(FailureKind.NETWORK, delivery = Delivery.MAY_HAVE_EXECUTED)
                base(method, path, body)
            }
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("unknown")))
            val unknown = box.all(testScope).single(); assertEquals("unknown", unknown.stage)
            val later = box.enqueue(testScope, 1, MessageDraft("later"))
            assertIs<Outcome.Failed>(repo.discardMessage(later.clientId))
            repo.discardMessage(unknown.clientId).get(); repo.discardMessage(unknown.clientId).get()
            repo.retryMessages(testScope).get()
            assertEquals(listOf("later"), sent); assertTrue(box.all(testScope).isEmpty())
        }
    }

    @Test fun rejectionBlocksSameTaskInCurrentAndLaterDrainsUntilDiscard() = runBlocking {
        queueTest { repo, box, sent, api ->
            val base = api.handler
            api.handler = { method, path, body ->
                if (path.endsWith("/messages") && body.obj()["text"] == "first") {
                    sent.add("first"); response(409)
                } else base(method, path, body)
            }
            val first = box.enqueue(testScope, 1, MessageDraft("first"))
            box.enqueue(testScope, 1, MessageDraft("second"))
            box.enqueue(testScope, 2, MessageDraft("other"))
            repo.resumeOutbox(testScope)
            assertEquals(listOf("first", "other"), sent)
            assertEquals(listOf("rejected", "queued"), box.all(testScope).map { it.stage })
            repo.resumeOutbox(testScope)
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("third")))
            repo.send(testScope, 2, MessageDraft("other-again")).get()
            assertEquals(listOf("first", "other", "other-again"), sent)
            repo.discardMessage(first.clientId).get(); repo.retryMessages(testScope).get()
            assertEquals(listOf("first", "other", "other-again", "second", "third"), sent)
            assertTrue(box.all(testScope).isEmpty())
        }
    }

    @Test fun explicitRetryResendsRejectedWithOriginalClientIdBeforeFollowingMessage() = runBlocking {
        queueTest { repo, box, sent, api ->
            val base = api.handler; var reject = true; val ids = mutableListOf<String>()
            api.handler = { method, path, body ->
                if (path.endsWith("/messages") && body.obj()["text"] == "first") {
                    ids.add(body.obj().str("clientId"))
                    if (reject) { sent.add("first"); response(409) } else base(method, path, body)
                } else base(method, path, body)
            }
            assertIs<Outcome.Failed>(repo.send(testScope, 1, MessageDraft("first")))
            val first = box.all(testScope).single()
            box.enqueue(testScope, 1, MessageDraft("second")); reject = false
            repo.retryMessages(testScope).get()
            assertEquals(listOf("first", "first", "second"), sent)
            assertEquals(listOf(first.clientId, first.clientId), ids)
            assertTrue(box.all(testScope).isEmpty())
        }
    }
}
