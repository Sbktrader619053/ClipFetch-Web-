package com.example.ui

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.download.AndroidVideoDownloadManager
import com.example.data.local.AppPreferencesRepository
import com.example.data.model.DownloadHistoryItem
import com.example.data.model.ExtractedVideoDto
import com.example.data.model.VideoFormatDto
import com.example.data.repository.ExtractionResult
import com.example.data.repository.VideoRepository
import com.example.data.util.VideoPlatform
import com.example.data.util.VideoUrlValidator
import java.util.UUID
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface ExtractionUiState {
    data object Idle : ExtractionUiState
    data object Loading : ExtractionUiState
    data class Success(
        val video: ExtractedVideoDto,
        val selectedFormat: VideoFormatDto,
        val sourceUrl: String,
    ) : ExtractionUiState
    data class Error(
        val message: String,
        val isConnectionIssue: Boolean = false,
    ) : ExtractionUiState
}

sealed interface ServerHealthState {
    data object Unknown : ServerHealthState
    data object Checking : ServerHealthState
    data class Connected(val ytDlpAvailable: Boolean, val ytDlpVersion: String?) : ServerHealthState
    data class Unreachable(val reason: String) : ServerHealthState
}

data class DownloaderUiState(
    val urlInput: String = "",
    val detectedPlatform: VideoPlatform = VideoPlatform.UNSUPPORTED,
    val extractionState: ExtractionUiState = ExtractionUiState.Idle,
    val serverBaseUrl: String = AppPreferencesRepository.DEFAULT_SERVER_URL,
    val serverHealth: ServerHealthState = ServerHealthState.Unknown,
    val recentDownloads: List<DownloadHistoryItem> = emptyList(),
    val showServerSheet: Boolean = false,
)

class DownloaderViewModel(
    private val repository: VideoRepository,
    private val preferences: AppPreferencesRepository,
    private val downloadManager: AndroidVideoDownloadManager,
) : ViewModel() {

    private val _uiState = MutableStateFlow(DownloaderUiState())
    val uiState: StateFlow<DownloaderUiState> = _uiState.asStateFlow()

    private val _events = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val events: SharedFlow<String> = _events.asSharedFlow()

    init {
        viewModelScope.launch {
            preferences.serverBaseUrlFlow.collectLatest { savedUrl ->
                _uiState.update { it.copy(serverBaseUrl = savedUrl) }
            }
        }
        viewModelScope.launch {
            preferences.historyFlow.collectLatest { history ->
                _uiState.update { it.copy(recentDownloads = history) }
            }
        }
    }

    fun onUrlChanged(newValue: String) {
        val cleaned = if (newValue.contains("http://") || newValue.contains("https://")) {
            VideoUrlValidator.extractFirstUrl(newValue)
        } else {
            newValue
        }
        val platform = VideoUrlValidator.detectPlatform(cleaned)
        _uiState.update { state ->
            state.copy(
                urlInput = cleaned,
                detectedPlatform = platform,
                extractionState = if (state.extractionState is ExtractionUiState.Error) {
                    ExtractionUiState.Idle
                } else {
                    state.extractionState
                },
            )
        }
    }

    fun onSharedTextReceived(sharedText: String) {
        val extracted = VideoUrlValidator.extractFirstUrl(sharedText)
        if (extracted.isNotBlank()) {
            onUrlChanged(extracted)
        }
    }

    fun clearUrl() {
        _uiState.update {
            it.copy(
                urlInput = "",
                detectedPlatform = VideoPlatform.UNSUPPORTED,
                extractionState = ExtractionUiState.Idle,
            )
        }
    }

    fun extractVideo() {
        val rawUrl = _uiState.value.urlInput.trim()
        if (rawUrl.isEmpty()) {
            _uiState.update {
                it.copy(
                    extractionState = ExtractionUiState.Error(
                        "Paste a TikTok, Facebook, Instagram, or direct MP4 link first.",
                    ),
                )
            }
            return
        }

        val currentServer = _uiState.value.serverBaseUrl
        _uiState.update { it.copy(extractionState = ExtractionUiState.Loading) }

        viewModelScope.launch {
            when (val result = repository.extractVideo(rawUrl, currentServer)) {
                is ExtractionResult.Success -> {
                    val video = result.video
                    val defaultFormat = video.formats.firstOrNull() ?: VideoFormatDto(
                        formatId = "best",
                        label = "Best MP4",
                        ext = "mp4",
                        url = video.downloadUrl,
                    )
                    _uiState.update {
                        it.copy(
                            extractionState = ExtractionUiState.Success(
                                video = video,
                                selectedFormat = defaultFormat,
                                sourceUrl = rawUrl,
                            ),
                            serverHealth = if (video.platform != VideoPlatform.DIRECT.displayName) {
                                ServerHealthState.Connected(ytDlpAvailable = true, ytDlpVersion = null)
                            } else {
                                it.serverHealth
                            },
                        )
                    }
                }

                is ExtractionResult.Error -> {
                    _uiState.update {
                        it.copy(
                            extractionState = ExtractionUiState.Error(
                                message = result.message,
                                isConnectionIssue = result.isConnectionIssue,
                            ),
                        )
                    }
                }
            }
        }
    }

    fun selectFormat(format: VideoFormatDto) {
        _uiState.update { state ->
            val current = state.extractionState
            if (current is ExtractionUiState.Success) {
                state.copy(extractionState = current.copy(selectedFormat = format))
            } else {
                state
            }
        }
    }

    fun downloadSelectedVideo() {
        val current = _uiState.value.extractionState as? ExtractionUiState.Success ?: return
        val format = current.selectedFormat
        startDownload(
            videoUrl = format.url,
            title = current.video.title,
            ext = format.ext,
            platform = current.video.platform,
            sourceUrl = current.sourceUrl,
            formatLabel = format.label,
        )
    }

    fun redownloadHistoryItem(item: DownloadHistoryItem) {
        startDownload(
            videoUrl = item.downloadUrl,
            title = item.title,
            ext = "mp4",
            platform = item.platform,
            sourceUrl = item.sourceUrl,
            formatLabel = item.formatLabel,
        )
    }

    private fun startDownload(
        videoUrl: String,
        title: String,
        ext: String,
        platform: String,
        sourceUrl: String,
        formatLabel: String,
    ) {
        val enqueueResult = downloadManager.enqueueDownload(
            videoUrl = videoUrl,
            title = title,
            ext = ext,
        )

        enqueueResult.onSuccess {
            _events.tryEmit("Download started — saving to Downloads folder")
            viewModelScope.launch {
                preferences.addHistoryItem(
                    DownloadHistoryItem(
                        id = UUID.randomUUID().toString(),
                        platform = platform,
                        title = title,
                        sourceUrl = sourceUrl,
                        downloadUrl = videoUrl,
                        formatLabel = formatLabel,
                        timestampMillis = System.currentTimeMillis(),
                    ),
                )
            }
        }.onFailure { err ->
            _events.tryEmit(err.localizedMessage ?: "Could not start download.")
        }
    }

    fun openVideoInBrowser(videoUrl: String) {
        downloadManager.openInBrowser(videoUrl).onFailure {
            _events.tryEmit("Unable to open video link.")
        }
    }

    fun openServerSettings() {
        _uiState.update { it.copy(showServerSheet = true) }
    }

    fun dismissServerSettings() {
        _uiState.update { it.copy(showServerSheet = false) }
    }

    fun saveAndTestServerUrl(rawServerUrl: String) {
        val normalized = VideoUrlValidator.normalizeServerBaseUrl(rawServerUrl)
        if (normalized == null) {
            _uiState.update {
                it.copy(
                    serverHealth = ServerHealthState.Unreachable(
                        "Enter a valid http:// or https:// URL (e.g. http://10.0.2.2:3000)",
                    ),
                )
            }
            return
        }

        _uiState.update {
            it.copy(
                serverBaseUrl = normalized,
                serverHealth = ServerHealthState.Checking,
            )
        }

        viewModelScope.launch {
            preferences.saveServerBaseUrl(normalized)
            val health = repository.checkServerHealth(normalized)
            health.onSuccess { dto ->
                _uiState.update {
                    it.copy(
                        serverHealth = ServerHealthState.Connected(
                            ytDlpAvailable = dto.ytDlpAvailable,
                            ytDlpVersion = dto.ytDlpVersion,
                        ),
                    )
                }
                val msg = if (dto.ytDlpAvailable) {
                    "Connected to Node.js backend (yt-dlp ready)"
                } else {
                    "Server connected, but yt-dlp was not found in PATH"
                }
                _events.tryEmit(msg)
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        serverHealth = ServerHealthState.Unreachable(
                            err.localizedMessage ?: "Server unreachable",
                        ),
                    )
                }
            }
        }
    }

    fun clearHistory() {
        viewModelScope.launch {
            preferences.clearHistory()
            _events.tryEmit("Recent activity cleared")
        }
    }

    companion object {
        fun provideFactory(context: Context): ViewModelProvider.Factory {
            val appContext = context.applicationContext
            val moshi = VideoRepository.createDefaultMoshi()
            val api = VideoRepository.createApi(moshi)
            val repository = VideoRepository(api, moshi)
            val preferences = AppPreferencesRepository(appContext, moshi)
            val downloadManager = AndroidVideoDownloadManager(appContext)

            return object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return DownloaderViewModel(
                        repository = repository,
                        preferences = preferences,
                        downloadManager = downloadManager,
                    ) as T
                }
            }
        }
    }
}
