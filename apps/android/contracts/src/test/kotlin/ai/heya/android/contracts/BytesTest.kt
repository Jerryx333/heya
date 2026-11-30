package ai.heya.android.contracts

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class BytesTest {
    @Test fun bytesOwnTheirStorageAndDoNotLogContents() {
        val input = "test-secret".toByteArray()
        val bytes = Bytes(input)
        input.fill(0)
        bytes.copy().fill(0)
        assertEquals(Bytes("test-secret".toByteArray()), bytes)
        assertFalse(bytes.toString().contains("test-secret"))
        assertEquals(bytes.hashCode(), Bytes("test-secret".toByteArray()).hashCode())
    }
}
