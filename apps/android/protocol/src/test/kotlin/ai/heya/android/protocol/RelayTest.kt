package ai.heya.android.protocol

import kotlin.test.*

class RelayTest {
    private val resource = javaClass.getResourceAsStream("/testvectors.json")!!.use { it.readBytes() }
    private val vectors = Json.decode(resource) as Map<*, *>
    private fun v(name: String) = unhex(vectors[name] as String)
    private fun handshake(provider: X25519Provider) = RelayHandshake(v("hostPublic"), provider.ephemeral(v("clientEphemeralPrivate")))

    @Test fun testvectorsSourceSha256() {
        assertEquals("a1d492889e6d61f1116545813068f1eeba26144fff1ba459b27988dc39874374", hex(sha256(resource)))
    }

    @Test fun testvectorsHandshakeAndBothDirectionsByteForByte() {
        for (provider in providers()) {
            provider.ephemeral(v("hostPrivate")).use { host ->
                assertContentEquals(v("hostPublic"), host.publicRaw)
                assertEquals(vectors["hostId"], RelayHandshake.hostId(host.publicRaw))
            }
            handshake(provider).use { handshake ->
                assertContentEquals(v("clientHello"), handshake.clientHello)
                handshake.finish(v("hostHello")).use { session ->
                    assertEquals(0uL, session.sendCounter); assertEquals(1uL, session.receiveCounter)
                    assertContentEquals(v("c2hCipher"), session.encrypt(v("c2hPlain")))
                    assertContentEquals(v("h2cPlain"), session.decrypt(v("h2cCipher")))
                    assertEquals(1uL, session.sendCounter); assertEquals(2uL, session.receiveCounter)
                }
                assertFails { handshake.finish(v("hostHello")) }
            }
            // 独立从主机方向 DH 重建 hello，覆盖 testvectors 的 f 私钥及确认密文。
            provider.ephemeral(v("hostPrivate")).use { host ->
                provider.ephemeral(v("hostEphemeralPrivate")).use { f ->
                    val e = v("clientHello").copyOfRange(1, 33)
                    val keys = relayKeys(host.publicRaw, e, f.publicRaw, host.sharedSecret(e), f.sharedSecret(e))
                    val reply = byteArrayOf(2) + f.publicRaw + aead(true, keys.copyOfRange(32, 64), 0u, CONFIRMATION)
                    assertContentEquals(v("hostHello"), reply)
                    RelayCipher(keys.copyOfRange(32, 64), keys.copyOfRange(0, 32), 1u, 0u).use { session ->
                        assertContentEquals(v("c2hPlain"), session.decrypt(v("c2hCipher")))
                        assertContentEquals(v("h2cCipher"), session.encrypt(v("h2cPlain")))
                    }
                    keys.fill(0)
                }
            }
        }
    }

    @Test fun badHandshakeIsTerminalAndDoesNotExposeSecrets() {
        for (provider in providers()) {
            for (bad in listOf(v("hostHello").copyOf(40), v("hostHello").also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() })) {
                handshake(provider).use { handshake ->
                    assertFailsWith<RelayAuthenticationException> { handshake.finish(bad) }
                    assertFails { handshake.finish(v("hostHello")) }
                }
            }
            val foreign = provider.ephemeral(ByteArray(32) { 7 })
            RelayHandshake(foreign.publicRaw, provider.ephemeral(v("clientEphemeralPrivate"))).use {
                assertFails { it.finish(v("hostHello")) }
            }
            foreign.close()
        }
    }

    @Test fun badCipherReplayCloseAndCounterExhaustionAreTerminal() {
        for (provider in providers()) {
            handshake(provider).finish(v("hostHello")).use { session ->
                session.decrypt(v("h2cCipher"))
                assertFails { session.decrypt(v("h2cCipher")) }
                assertFails { session.encrypt(byteArrayOf()) }
            }
            handshake(provider).finish(v("hostHello")).use { session ->
                assertFails { session.decrypt(v("h2cCipher").also { it[1] = (it[1].toInt() xor 1).toByte() }) }
                assertFails { session.decrypt(v("h2cCipher")) }
            }
        }
        RelayCipher(ByteArray(32), ByteArray(32), ULong.MAX_VALUE, 0u).use {
            assertFails { it.encrypt(byteArrayOf()) }; assertFails { it.decrypt(v("h2cCipher")) }
        }
        RelayCipher(ByteArray(32), ByteArray(32), 0u, ULong.MAX_VALUE).use {
            assertFails { it.decrypt(v("h2cCipher")) }; assertFails { it.encrypt(byteArrayOf()) }
        }
    }
}
