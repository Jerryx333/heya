package ai.heya.android.contracts

interface Images {
    /** Authenticated attachment bytes, never a public URL. Implementations must bound download size.
     * Default keeps the phase-2 engine source-compatible until its download adapter is connected. */
    suspend fun load(scope: HostScope, attachment: Attachment): Outcome<Bytes> =
        Outcome.Failed(Failure(FailureKind.NOT_FOUND, "image-read-unavailable", null, Delivery.NOT_SENT))
    /** 系统选择器读出的图片；实现受限解码、重编码去掉元数据后加密保存。 */
    suspend fun stage(scope: HostScope, encoded: Bytes): Outcome<StagedImage>
    suspend fun discard(scope: HostScope, image: StagedImage): Outcome<Unit>
}
