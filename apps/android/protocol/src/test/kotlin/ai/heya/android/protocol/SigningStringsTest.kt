package ai.heya.android.protocol

import kotlin.test.*

class SigningStringsTest {
    private val ts = "1792690000000"
    private val nonce = "AbCdEfGhIjKlMnOpQrStUv"
    private val emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

    @Test fun heyaAppV1MatchesIosOpenSslFixtureByteForByte() {
        // apps/ios/Tests/TestSupport.swift:16 Fixture.opensslSigningString，原文完整保留。
        val expected = "heya-app-v1\nGET\n/api/history?before=120&limit=50\n1792690000000\nAbCdEfGhIjKlMnOpQrStUv\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        assertContentEquals(expected.toByteArray(), SigningStrings.heya("get", "/api/history?before=120&limit=50", ts, nonce))
    }

    @Test fun heyaCloudV1MatchesIosHostsSampleByteForByte() {
        // CloudTests.swift:51 的 cn / GET /v1/hosts；原测试的随机 ts/nonce 固定为 Fixture 值。
        val expected = "heya-cloud-v1\ncn\nGET\n/v1/hosts\n$ts\n$nonce\n$emptyHash"
        assertContentEquals(expected.toByteArray(), SigningStrings.cloud("cn", "GET", "/v1/hosts", ts, nonce))
        assertFalse(SigningStrings.cloud("cn", "GET", "/v1/hosts", ts, nonce)
            .contentEquals(SigningStrings.cloud("intl", "GET", "/v1/hosts", ts, nonce)))
        // CloudClient.swift:139 保留 method 原值，不套用 heya 的 uppercased。
        assertContentEquals(expected.replace("\nGET\n", "\nget\n").toByteArray(), SigningStrings.cloud("cn", "get", "/v1/hosts", ts, nonce))
    }

    @Test fun heyaRelayV2MatchesIosChallengeSampleByteForByte() {
        // RelayTests.swift:101 / RelayTestSupport.swift:239；随机 UUID 换成固定公共夹具。
        val challenge = "challenge-00000000-0000-0000-0000-000000000000"
        assertContentEquals("heya-relay-v2\ncn\n$challenge\nclient".toByteArray(), SigningStrings.challenge("cn", challenge))
        assertContentEquals("heya-relay-v2\nintl\n$challenge\npeer".toByteArray(), SigningStrings.challenge("intl", challenge, "peer"))
    }

    @Test fun bodyAndRawQueryAreNotReencodedAndNoTrailingNewline() {
        // SigningTests.swift:65 的 POST 正文签名结构；固定 {} 的 SHA-256。
        val expected = "heya-app-v1\nPOST\n/api/messages?x=%2f&x=1\n$ts\n$nonce\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
        assertContentEquals(expected.toByteArray(), SigningStrings.heya("POST", "/api/messages?x=%2f&x=1", ts, nonce, "{}".toByteArray()))
        assertFails { SigningStrings.challenge("cn\nintl", "n") }
    }
}
