package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.SigningStrings
import kotlinx.coroutines.*
import java.security.Signature
import kotlin.test.*

class CloudAccountsTest {
    @Test fun ordinaryRequestsFailOverAndResignNodeDomain() = runBlocking {
        val keys = FakeKeys(); val alias = keys.createP256(); val identity = CloudIdentity("a", "d", alias)
        val order = testNodeOrder(region = CloudNodeId.CN); val seen = mutableListOf<CloudNodeId>()
        var nonce = 0
        val client = CloudClient(order, CloudHttp { node, request ->
            seen.add(node.id)
            val headers = request.headers.toMap()
            val signed = SigningStrings.cloud(node.id.wire, request.method, request.path, headers.getValue("X-Heya-Timestamp"), headers.getValue("X-Heya-Nonce"), request.body.copy())
            assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(keys.pairs.getValue(alias).public); update(signed); verify(unb64(headers.getValue("X-Heya-Signature"))) })
            if (node.id == CloudNodeId.CN) response(401, mapOf("error" to "unauthorized")) else response(body = mapOf("devices" to emptyList<Any>()))
        }, RequestSigner(keys, { 100L }, { "nonce-${++nonce}-long-enough" }))
        client.signed(identity, HttpRequest("GET", "/v1/devices"))
        assertEquals(listOf(CloudNodeId.CN, CloudNodeId.INTL), seen); assertEquals(2, nonce); assertEquals(CloudNodeId.INTL, order.current()[0].id)
    }
    @Test fun oauthViaNodeAndRestoredAttemptNeverFinishOnDifferentNode() = runBlocking {
        val keys = FakeKeys(); val store = MemoryStore(); val order = testNodeOrder(region = CloudNodeId.CN)
        val calls = mutableListOf<Pair<CloudNodeId, String>>()
        val http = CloudHttp { node, request ->
            calls.add(node.id to request.path)
            when (request.path) {
                "/v1/auth/methods" -> response(body = mapOf("methods" to listOf("email"), "via" to mapOf("google" to "intl")))
                "/v1/auth/oauth/google/start" -> response(body = mapOf("flow" to "flow", "url" to "https://example.test/oauth"))
                "/v1/auth/oauth/finish" -> {
                    val data = json(request.body.copy()); val device = data["device"].obj()
                    assertEquals("android", device["platform"]); assertEquals("client", device["kind"])
                    assertEquals("result", data["result"])
                    assertEquals(65, unb64(device.str("key")).size)
                    val message = "heya-cloud-v1 join\nflow\n${device.str("key")}".toByteArray()
                    assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(keys.pairs.values.single().public); update(message); verify(unb64(data.str("sig"))) })
                    response(body = mapOf("account" to "a", "device" to "d"))
                }
                else -> error("Unexpected endpoint")
            }
        }
        val client = CloudClient(order, http, RequestSigner(keys))
        val first = CloudAccounts(client, keys, store, { 1000 })
        val started = first.startOAuth(OAuthProvider.GOOGLE).get(); assertEquals(CloudNodeId.INTL, started.attempt.node)
        order.answered(CloudNodeId.CN)
        val restored = CloudAccounts(client, keys, store, { 2000 })
        assertIs<LoginState.Waiting>(restored.login.value)
        restored.acceptRedirect("heya://login?r=result").get()
        assertEquals(CloudNodeId.INTL to "/v1/auth/oauth/finish", calls.last())
        assertIs<LoginState.SignedIn>(restored.login.value)
        assertNull(store.read(ObjectKey("login")))
    }
    @Test fun emailFinishStaysPinnedAndLogoutDeletesLocalIdentityWhenOffline() = runBlocking {
        val keys = FakeKeys(); val store = MemoryStore(); val order = testNodeOrder(region = CloudNodeId.CN)
        val finishNodes = mutableListOf<CloudNodeId>()
        val client = CloudClient(order, CloudHttp { node, request -> when (request.path) {
            "/v1/auth/methods" -> response(body = mapOf("methods" to listOf("email")))
            "/v1/auth/code/start" -> response(body = mapOf("flow" to "flow", "resend" to 60))
            "/v1/auth/code/finish" -> { finishNodes.add(node.id); response(body = mapOf("account" to "a", "device" to "d")) }
            else -> fail(FailureKind.NETWORK)
        } }, RequestSigner(keys))
        val accounts = CloudAccounts(client, keys, store, { 1000 })
        val flow = accounts.startEmail("test@example.test").get(); order.answered(CloudNodeId.INTL)
        accounts.finishEmail(flow.id, "123456").get(); assertEquals(listOf(CloudNodeId.CN), finishNodes)
        val signout = accounts.signOut().get(); assertFalse(signout.remoteRevocationConfirmed)
        assertTrue(keys.pairs.isEmpty()); assertTrue(store.data.isEmpty()); assertIs<LoginState.SignedOut>(accounts.login.value)
        Unit
    }
    @Test fun windowsAndLegacyDevicePlatformsSurviveRosterDecoding() = runBlocking {
        val keys = FakeKeys()
        val client = CloudClient(testNodeOrder(), CloudHttp { _, request -> when (request.path) {
            "/v1/auth/methods" -> response(body = mapOf("methods" to listOf("email")))
            "/v1/auth/code/start" -> response(body = mapOf("flow" to "flow", "resend" to 60))
            "/v1/auth/code/finish" -> response(body = mapOf("account" to "a", "device" to "d"))
            "/v1/devices" -> response(body = mapOf("devices" to listOf(
                mapOf("id" to "win", "kind" to "client", "name" to "PC", "platform" to "windows"),
                mapOf("id" to "old", "kind" to "client", "name" to "Old PC")
            )))
            else -> error("Unexpected endpoint")
        } }, RequestSigner(keys))
        val accounts = CloudAccounts(client, keys, MemoryStore())
        val attempt = accounts.startEmail("test@example.test").get()
        accounts.finishEmail(attempt.id, "123456").get()
        assertEquals(listOf("windows", null), accounts.devices().get().map { it.platform })
    }
    @Test fun canceledLoginCannotCommitLateResponse() = runBlocking {
        val keys = FakeKeys(); val store = MemoryStore(); val entered = CompletableDeferred<Unit>(); val release = CompletableDeferred<Unit>()
        val client = CloudClient(testNodeOrder(), CloudHttp { _, request -> when (request.path) {
            "/v1/auth/methods" -> response(body = mapOf("methods" to listOf("email")))
            "/v1/auth/code/start" -> response(body = mapOf("flow" to "f"))
            else -> { entered.complete(Unit); release.await(); response(body = mapOf("account" to "a", "device" to "d")) }
        } }, RequestSigner(keys))
        val accounts = CloudAccounts(client, keys, store)
        val attempt = accounts.startEmail("test@example.test").get()
        val finish = async { accounts.finishEmail(attempt.id, "123456") }
        entered.await(); accounts.cancelLogin(attempt.id); release.complete(Unit)
        assertIs<Outcome.Failed>(finish.await()); assertNull(accounts.currentIdentity()); assertTrue(keys.pairs.isEmpty())
    }
    @Test fun callbackRejectsDuplicatesConflictingFieldsAndNoFlow() = runBlocking {
        for (url in listOf("https://login?r=x", "heya://login?r=x&r=y", "heya://login?r=x&error=denied", "heya://login?r=", "heya://login/path?r=x", "heya://attacker@login?r=x")) {
            assertFails { parseLoginRedirect(url) }
        }
        assertEquals("a+b", parseLoginRedirect("heya://login?r=a%2Bb"))
        val keys = FakeKeys()
        val accounts = CloudAccounts(CloudClient(testNodeOrder(), CloudHttp { _, _ -> error("Must not call network") }, RequestSigner(keys)), keys, MemoryStore())
        assertIs<Outcome.Failed>(accounts.acceptRedirect("heya://login?r=x"))
        Unit
    }
    @Test fun deviceApprovalPersistsSecretAndBackgroundCancelsPolling() = runBlocking {
        val keys = FakeKeys(); val store = MemoryStore(); val polled = CompletableDeferred<Unit>(); var approved = false
        val client = CloudClient(testNodeOrder(), CloudHttp { _, request -> when (request.path) {
            "/v1/auth/methods" -> response(body = mapOf("methods" to emptyList<Any>()))
            "/v1/auth/device/start" -> {
                val body = json(request.body.copy()); val device = body["device"].obj()
                assertEquals("android", device["platform"])
                val message = "heya-cloud-v1 devicecode\n\n${device.str("key")}\n".toByteArray()
                assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(keys.pairs.values.single().public); update(message); verify(unb64(body.str("sig"))) })
                response(body = mapOf("deviceCode" to "poll-secret", "userCode" to "ABCD-EFGH", "expiresIn" to 600, "interval" to 3))
            }
            "/v1/auth/device/poll" -> {
                assertEquals("poll-secret", json(request.body.copy())["deviceCode"]); polled.complete(Unit)
                if (approved) response(body = mapOf("account" to "a", "device" to "d")) else response(428, mapOf("error" to "pending"))
            }
            else -> error("Unexpected endpoint")
        } }, RequestSigner(keys))
        val accounts = CloudAccounts(client, keys, store)
        val start = accounts.startDeviceApproval().get()
        assertFalse(start.toString().contains("poll-secret"))
        val polling = async { accounts.pollDeviceApproval(start.attempt.id) }
        withTimeout(3000) { polled.await() }
        accounts.setForeground(false); polling.join(); assertTrue(polling.isCancelled)
        val restored = CloudAccounts(client, keys, store); approved = true
        assertEquals("d", restored.pollDeviceApproval(start.attempt.id).get().deviceId)
    }
}
