package ai.heya.android.protocol

/**
 * TweetNaCl 20140427 crypto_scalarmult 及其域运算的 Kotlin 移植（公有领域）。
 * 来源 https://tweetnacl.cr.yp.to/20140427/tweetnacl.c ，car25519 至 crypto_scalarmult。
 * 保持 16 个 16-bit limb、固定轮数及掩码交换；不使用 BigInteger 或秘密相关分支。
 * Kotlin/JVM 不承诺机器码恒定时间；仅用于 API 29–32 的一次性临时 DH。
 */
class TweetNaClX25519Provider : X25519Provider {
    override fun scalarMult(privateScalar: ByteArray, peerPublic: ByteArray): ByteArray {
        require(privateScalar.size == 32 && peerPublic.size == 32) { "X25519 length" }
        val z = privateScalar.copyOf()
        z[31] = ((z[31].toInt() and 127) or 64).toByte()
        z[0] = (z[0].toInt() and 248).toByte()
        val x = LongArray(16) { (peerPublic[2 * it].toLong() and 255) + ((peerPublic[2 * it + 1].toLong() and 255) shl 8) }
        x[15] = x[15] and 0x7fff
        val a = LongArray(16).also { it[0] = 1 }
        val b = x.copyOf()
        val c = LongArray(16)
        val d = LongArray(16).also { it[0] = 1 }
        val e = LongArray(16)
        val f = LongArray(16)
        val constant = LongArray(16).also { it[0] = 0xdb41; it[1] = 1 }
        try {
            for (i in 254 downTo 0) {
                val r = (z[i shr 3].toInt() shr (i and 7)) and 1
                select(a, b, r); select(c, d, r)
                add(e, a, c); subtract(a, a, c); add(c, b, d); subtract(b, b, d)
                multiply(d, e, e); multiply(f, a, a); multiply(a, c, a); multiply(c, b, e)
                add(e, a, c); subtract(a, a, c); multiply(b, a, a); subtract(c, d, f)
                multiply(a, c, constant); add(a, a, d); multiply(c, c, a)
                multiply(a, d, f); multiply(d, b, x); multiply(b, e, e)
                select(a, b, r); select(c, d, r)
            }
            invert(c, c); multiply(a, a, c)
            return checkedSecret(pack(a))
        } finally {
            z.fill(0)
            for (v in arrayOf(x, a, b, c, d, e, f)) v.fill(0)
        }
    }

    private fun carry(o: LongArray) {
        for (i in 0..15) {
            o[i] += 1L shl 16
            val c = o[i] shr 16
            if (i < 15) o[i + 1] += c - 1 else o[0] += 38 * (c - 1)
            o[i] -= c shl 16
        }
    }

    private fun select(p: LongArray, q: LongArray, bit: Int) {
        val mask = (bit.toLong() - 1).inv()
        for (i in 0..15) {
            val t = mask and (p[i] xor q[i])
            p[i] = p[i] xor t; q[i] = q[i] xor t
        }
    }

    private fun pack(n: LongArray): ByteArray {
        val t = n.copyOf()
        val m = LongArray(16)
        carry(t); carry(t); carry(t)
        repeat(2) {
            m[0] = t[0] - 0xffed
            for (i in 1..14) {
                m[i] = t[i] - 0xffff - ((m[i - 1] shr 16) and 1)
                m[i - 1] = m[i - 1] and 0xffff
            }
            m[15] = t[15] - 0x7fff - ((m[14] shr 16) and 1)
            val bit = ((m[15] shr 16) and 1).toInt()
            m[14] = m[14] and 0xffff
            select(t, m, 1 - bit)
        }
        val out = ByteArray(32)
        for (i in 0..15) { out[2 * i] = t[i].toByte(); out[2 * i + 1] = (t[i] shr 8).toByte() }
        t.fill(0); m.fill(0)
        return out
    }

    private fun add(o: LongArray, a: LongArray, b: LongArray) { for (i in 0..15) o[i] = a[i] + b[i] }
    private fun subtract(o: LongArray, a: LongArray, b: LongArray) { for (i in 0..15) o[i] = a[i] - b[i] }

    private fun multiply(o: LongArray, a: LongArray, b: LongArray) {
        val t = LongArray(31)
        for (i in 0..15) for (j in 0..15) t[i + j] += a[i] * b[j]
        for (i in 0..14) t[i] += 38 * t[i + 16]
        for (i in 0..15) o[i] = t[i]
        carry(o); carry(o); t.fill(0)
    }

    private fun invert(o: LongArray, input: LongArray) {
        val c = input.copyOf()
        for (a in 253 downTo 0) {
            multiply(c, c, c)
            if (a != 2 && a != 4) multiply(c, c, input)
        }
        c.copyInto(o); c.fill(0)
    }
}
