package com.example.data.network

import com.example.data.model.ExtractRequest
import com.example.data.model.ExtractedVideoDto
import com.example.data.model.HealthResponseDto
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Url

interface VideoDownloaderApi {
    @GET
    suspend fun checkHealth(@Url endpointUrl: String): HealthResponseDto

    @POST
    suspend fun extractVideo(
        @Url endpointUrl: String,
        @Body request: ExtractRequest,
    ): ExtractedVideoDto
}
