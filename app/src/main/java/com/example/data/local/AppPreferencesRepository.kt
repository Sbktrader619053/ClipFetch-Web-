package com.example.data.local

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.data.model.DownloadHistoryItem
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.clipFetchDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "clipfetch_prefs",
)

class AppPreferencesRepository(
    private val context: Context,
    moshi: Moshi,
) {
    private val historyListType = Types.newParameterizedType(
        List::class.java,
        DownloadHistoryItem::class.java,
    )
    private val historyAdapter = moshi.adapter<List<DownloadHistoryItem>>(historyListType)

    val serverBaseUrlFlow: Flow<String> = context.clipFetchDataStore.data.map { prefs ->
        prefs[KEY_SERVER_URL] ?: DEFAULT_SERVER_URL
    }

    val historyFlow: Flow<List<DownloadHistoryItem>> = context.clipFetchDataStore.data.map { prefs ->
        val raw = prefs[KEY_HISTORY_JSON].orEmpty()
        if (raw.isBlank()) {
            emptyList()
        } else {
            runCatching { historyAdapter.fromJson(raw).orEmpty() }.getOrDefault(emptyList())
        }
    }

    suspend fun saveServerBaseUrl(url: String) {
        context.clipFetchDataStore.edit { prefs ->
            prefs[KEY_SERVER_URL] = url.trimEnd('/')
        }
    }

    suspend fun addHistoryItem(item: DownloadHistoryItem) {
        context.clipFetchDataStore.edit { prefs ->
            val current = prefs[KEY_HISTORY_JSON]
                ?.let { runCatching { historyAdapter.fromJson(it).orEmpty() }.getOrDefault(emptyList()) }
                .orEmpty()
            val updated = (listOf(item) + current.filterNot { it.sourceUrl == item.sourceUrl })
                .take(MAX_HISTORY_ITEMS)
            prefs[KEY_HISTORY_JSON] = historyAdapter.toJson(updated)
        }
    }

    suspend fun clearHistory() {
        context.clipFetchDataStore.edit { prefs ->
            prefs.remove(KEY_HISTORY_JSON)
        }
    }

    companion object {
        // 10.0.2.2 routes from the Android emulator to localhost on the host machine
        const val DEFAULT_SERVER_URL = "http://10.0.2.2:3000"
        private const val MAX_HISTORY_ITEMS = 15
        private val KEY_SERVER_URL = stringPreferencesKey("server_base_url")
        private val KEY_HISTORY_JSON = stringPreferencesKey("download_history_json")
    }
}
