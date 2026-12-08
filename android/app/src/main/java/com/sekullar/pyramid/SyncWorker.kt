package com.sekullar.pyramid

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** Background sync: runs about every 15 minutes (Android's minimum) on an unmetered network, app open or not. */
class SyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        Sync.runNow(applicationContext)
        return Result.success() // a failed sync is only a status line; the next run tries again
    }
}

object SyncSchedule {
    private const val NAME = "pyramid-background-sync"

    /** Call when the app starts and after pairing. Does nothing while not paired. KEEP leaves a running schedule untouched. */
    fun ensure(ctx: Context) {
        if (!PairingStore(ctx).paired) return cancel(ctx)
        val request = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
            .build()
        WorkManager.getInstance(ctx.applicationContext).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun cancel(ctx: Context) {
        WorkManager.getInstance(ctx.applicationContext).cancelUniqueWork(NAME)
    }
}
