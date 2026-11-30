package ai.heya.android.engine

import ai.heya.android.contracts.*
import kotlinx.coroutines.*
import kotlin.test.*

class ReviewCloudTest {
    @Test fun oauthErrorEndsAttemptAndAllowsFreshLogin() = runBlocking {
        for (code in listOf("flow-gone", "provider")) {
            val keys = FakeKeys(); val store = MemoryStore()
            val client = CloudClient(testNodeOrder(), CloudHttp { _, request -> when (request.path) {
                "/v1/auth/methods" -> response()
                "/v1/auth/oauth/github/start" -> response(body = mapOf("flow" to "flow", "url" to "https://example.test/login"))
                else -> error("An error callback must never call finish")
            } }, RequestSigner(keys))
            val accounts = CloudAccounts(client, keys, store)
            accounts.startOAuth(OAuthProvider.GITHUB).get()
            val result = assertIs<Outcome.Failed>(accounts.acceptRedirect("heya://login?error=$code"))
            assertEquals(code, result.failure.code)
            assertEquals(result.failure, assertIs<LoginState.Failed>(accounts.login.value).failure)
            assertNull(store.read(ObjectKey("login"))); assertTrue(keys.pairs.isEmpty())
            accounts.startOAuth(OAuthProvider.GITHUB).get(); assertIs<LoginState.Waiting>(accounts.login.value)
        }
    }
    @Test fun cloudUsesTotalDeadlineAndOnlyGatewayOrNetworkFailover() = runBlocking {
        val keys = FakeKeys(); val identity = CloudIdentity("a", "d", keys.createP256())
        for (status in listOf(500, 502, 503, 504, 403)) {
            val seen = mutableListOf<CloudNodeId>()
            val client = CloudClient(testNodeOrder(region = CloudNodeId.CN), CloudHttp { node, _ ->
                seen.add(node.id); if (node.id == CloudNodeId.CN) response(status) else response()
            }, RequestSigner(keys))
            val result = outcome { client.signed(identity, HttpRequest("GET", "/v1/devices")) }
            if (status in listOf(502, 503, 504)) { assertIs<Outcome.Success<*>>(result); assertEquals(2, seen.size) }
            else { assertIs<Outcome.Failed>(result); assertEquals(1, seen.size) }
        }
        val seen = mutableListOf<CloudNodeId>(); var canceled = false
        val client = CloudClient(testNodeOrder(region = CloudNodeId.CN), CloudHttp { node, _ ->
            seen.add(node.id)
            if (node.id == CloudNodeId.CN) try { awaitCancellation() } finally { canceled = true }
            response()
        }, RequestSigner(keys), timeoutMillis = 40)
        withTimeout(1000) { client.signed(identity, HttpRequest("GET", "/v1/devices")) }
        assertTrue(canceled); assertEquals(listOf(CloudNodeId.CN, CloudNodeId.INTL), seen)
    }
    @Test fun emailStartFailsOverButFinishRemainsPinned() = runBlocking {
        val keys = FakeKeys(); val calls = mutableListOf<Pair<CloudNodeId, String>>()
        val order = testNodeOrder(region = CloudNodeId.CN)
        val client = CloudClient(order, CloudHttp { node, request ->
            calls.add(node.id to request.path)
            when (request.path) {
                "/v1/auth/methods" -> response()
                "/v1/auth/code/start" -> if (node.id == CloudNodeId.CN) response(503) else response(body = mapOf("flow" to "f"))
                "/v1/auth/code/finish" -> response(body = mapOf("account" to "a", "device" to "d"))
                else -> error("Unexpected path")
            }
        }, RequestSigner(keys))
        val accounts = CloudAccounts(client, keys, MemoryStore())
        val attempt = accounts.startEmail("test@example.test").get()
        assertEquals(CloudNodeId.INTL, attempt.node); order.answered(CloudNodeId.CN)
        accounts.finishEmail(attempt.id, "123456").get()
        assertEquals(CloudNodeId.INTL to "/v1/auth/code/finish", calls.last())
        assertEquals(2, calls.count { it.second.endsWith("code/start") })
    }
    @Test fun callerTimeoutDoesNotBecomeNodeFailover() = runBlocking<Unit> {
        val keys = FakeKeys(); val identity = CloudIdentity("a", "d", keys.createP256()); var calls = 0
        val client = CloudClient(testNodeOrder(), CloudHttp { _, _ -> calls++; awaitCancellation() }, RequestSigner(keys), timeoutMillis = 1000)
        assertFailsWith<TimeoutCancellationException> { withTimeout(50) { client.signed(identity, HttpRequest("GET", "/v1/devices")) } }
        assertEquals(1, calls)
    }

}
