package com.example.data.model

import com.squareup.moshi.JsonClass

@JsonClass(generateAdapter = true)
data class ExtractRequest(
    val url: String,
)

@JsonClass(generateAdapter = true)
data class VideoFormatDto(
    val formatId: String,
    val label: String,
    val ext: String = "mp4",
    val resolution: String? = null,
    val fileSizeBytes: Long? = null,
    val url: String,
)

@JsonClass(generateAdapter = true)
data class ExtractedVideoDto(
    val platform: String,
    val title: String,
    val uploader: String? = null,
    val thumbnail: String? = null,
    val durationSeconds: Int? = null,
    val downloadUrl: String,
    val formats: List<VideoFormatDto> = emptyList(),
)

@JsonClass(generateAdapter = true)
data class HealthResponseDto(
    val status: String,
    val ytDlpAvailable: Boolean = false,
    val ytDlpVersion: String? = null,
)

@JsonClass(generateAdapter = true)
data class ApiErrorDto(
    val error: String? = null,
)

@JsonClass(generateAdapter = true)
data class DownloadHistoryItem(
    val id: String,
    val platform: String,
    val title: String,
    val sourceUrl: String,
    val downloadUrl: String,
    val formatLabel: String,
    val timestampMillis: Long,
)
