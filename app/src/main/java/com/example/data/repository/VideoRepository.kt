package com.example.data.repository

import com.example.data.model.ApiErrorDto
import com.example.data.model.ExtractRequest
import com.example.data.model.ExtractedVideoDto
import com.example.data.model.HealthResponseDto
import com.example.data.model.VideoFormatDto
import com.example.data.network.VideoDownloaderApi
import com.example.data.util.VideoPlatform
import com.example.data.util.VideoUrlValidator
import com.squareup.moshi.Moshi
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory

sealed interface ExtractionResult {
    data class Success(val video: ExtractedVideoDto) : ExtractionResult
    data class Error(val message: String, val isConnectionIssue: Boolean = false) : ExtractionResult
}

class VideoRepository(
    private val api: VideoDownloaderApi,
    private val moshi: Moshi,
) {
    private val errorAdapter = moshi.adapter(ApiErrorDto::class.java)

    suspend fun checkServerHealth(serverBaseUrl: String): Result<HealthResponseDto> {
        val normalized = VideoUrlValidator.normalizeServerBaseUrl(serverBaseUrl)
            ?: return Result.failure(IllegalArgumentException("Enter a valid http:// or https:// server URL."))

        return try {
            val response = api.checkHealth("$normalized/api/health")
            Result.success(response)
        } catch (e: Exception) {
            Result.failure(Exception(friendlyNetworkError(e, normalized)))
        }
    }

    suspend fun extractVideo(rawInput: String, serverBaseUrl: String): ExtractionResult {
        val cleanedUrl = VideoUrlValidator.extractFirstUrl(rawInput)
        if (!VideoUrlValidator.isSafeHttpUrl(cleanedUrl)) {
            return ExtractionResult.Error("Please paste a valid https:// video link.")
        }

        val platform = VideoUrlValidator.detectPlatform(cleanedUrl)

        // Direct MP4/WebM/MOV links can be downloaded immediately without needing yt-dlp
        if (platform == VideoPlatform.DIRECT) {
            val ext = cleanedUrl.substringAfterLast('.', "mp4").substringBefore('?').take(6)
            val directFormat = VideoFormatDto(
                formatId = "direct",
                label = "Direct ${ext.uppercase()}",
                ext = ext.lowercase(),
                resolution = "Original",
                fileSizeBytes = null,
                url = cleanedUrl,
            )
            return ExtractionResult.Success(
                ExtractedVideoDto(
                    platform = VideoPlatform.DIRECT.displayName,
                    title = "Direct Video File",
                    uploader = null,
                    thumbnail = null,
                    durationSeconds = null,
                    downloadUrl = cleanedUrl,
                    formats = listOf(directFormat),
                ),
            )
        }

        if (platform == VideoPlatform.UNSUPPORTED) {
            return ExtractionResult.Error(
                "Supported links: TikTok, Facebook, Instagram, or direct .mp4 video URLs.",
            )
        }

        val normalizedServer = VideoUrlValidator.normalizeServerBaseUrl(serverBaseUrl)
            ?: return ExtractionResult.Error(
                "Invalid backend server URL. Open Backend Settings to configure your Node.js server.",
                isConnectionIssue = true,
            )

        return try {
            val extracted = api.extractVideo(
                endpointUrl = "$normalizedServer/api/extract",
                request = ExtractRequest(url = cleanedUrl),
            )
            val safeFormats = extracted.formats.filter { VideoUrlValidator.isSafeHttpUrl(it.url) }
            val safePrimary = when {
                VideoUrlValidator.isSafeHttpUrl(extracted.downloadUrl) -> extracted.downloadUrl
                safeFormats.isNotEmpty() -> safeFormats.first().url
                else -> return ExtractionResult.Error("Backend returned an invalid video URL.")
            }
            ExtractionResult.Success(
                extracted.copy(
                    downloadUrl = safePrimary,
                    formats = safeFormats.ifEmpty {
                        listOf(
                            VideoFormatDto(
                                formatId = "best",
                                label = "Best MP4",
                                ext = "mp4",
                                url = safePrimary,
                            ),
                        )
                    },
                ),
            )
        } catch (e: HttpException) {
            val serverMessage = parseErrorBody(e)
            ExtractionResult.Error(
                message = serverMessage ?: "Server returned error ${e.code()}. Check that the video is public.",
            )
        } catch (e: Exception) {
            ExtractionResult.Error(
                message = friendlyNetworkError(e, normalizedServer),
                isConnectionIssue = true,
            )
        }
    }

    private fun parseErrorBody(e: HttpException): String? {
        return try {
            val raw = e.response()?.errorBody()?.string().orEmpty()
            if (raw.isBlank()) null else errorAdapter.fromJson(raw)?.error
        } catch (_: Exception) {
            null
        }
    }

    private fun friendlyNetworkError(e: Exception, serverUrl: String): String {
        return when (e) {
            is ConnectException ->
                "Cannot reach Node.js backend at $serverUrl. Start the server (npm start in backend/) or update Server Settings."
            is UnknownHostException ->
                "Server host not found ($serverUrl). Check your backend URL and internet connection."
            is SocketTimeoutException ->
                "Backend timed out while running yt-dlp. Please try again."
            is IOException ->
                "Network error connecting to $serverUrl: ${e.localizedMessage ?: "connection failed"}"
            else ->
                e.localizedMessage ?: "Unexpected error while extracting video."
        }
    }

    companion object {
        fun createDefaultMoshi(): Moshi = Moshi.Builder().build()

        fun createApi(moshi: Moshi): VideoDownloaderApi {
            val client = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(35, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build()

            val retrofit = Retrofit.Builder()
                .baseUrl("http://10.0.2.2:3000/")
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create(moshi))
                .build()

            return retrofit.create(VideoDownloaderApi::class.java)
        }
    }
}
