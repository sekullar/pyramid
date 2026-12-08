package com.sekullar.pyramid

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Finds Pyramid on the local network by name (mDNS / DNS-SD, service type _pyramid._tcp), so a PC whose address changed is
 * found again without a new QR code. It only lists who is there; nothing is trusted until the sealed hello with the
 * pairing key succeeds (a stranger's answer is a plain 404 and is ignored).
 */
object Discovery {
    const val SERVICE_TYPE = "_pyramid._tcp."

    /** Blocks for up to `timeoutMs`. Never call on the main thread. Returns (address, port) pairs. */
    fun find(ctx: Context, timeoutMs: Long = 4000): List<Pair<String, Int>> {
        val nsd = ctx.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return emptyList()
        val found = CopyOnWriteArrayList<Pair<String, Int>>()
        val pending = java.util.concurrent.LinkedBlockingQueue<NsdServiceInfo>()
        val done = CountDownLatch(1)
        val deadline = System.currentTimeMillis() + timeoutMs

        val discovery = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onStartDiscoveryFailed(type: String, code: Int) { done.countDown() }
            override fun onStopDiscoveryFailed(type: String, code: Int) {}
            override fun onServiceLost(info: NsdServiceInfo) {}
            override fun onServiceFound(info: NsdServiceInfo) { pending.offer(info) }
        }
        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery)
        } catch (e: Exception) {
            return emptyList()
        }
        try {
            // Android resolves one service at a time.
            while (System.currentTimeMillis() < deadline) {
                val info = pending.poll(200, TimeUnit.MILLISECONDS) ?: continue
                val resolved = CountDownLatch(1)
                @Suppress("DEPRECATION")
                nsd.resolveService(info, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(i: NsdServiceInfo, code: Int) { resolved.countDown() }
                    @Suppress("DEPRECATION")
                    override fun onServiceResolved(i: NsdServiceInfo) {
                        val host = i.host?.hostAddress
                        if (host != null && !host.contains(':') && i.port in 1..65535) found.add(host to i.port) // IPv4 only, the desktop listens on IPv4
                        resolved.countDown()
                    }
                })
                resolved.await(1500, TimeUnit.MILLISECONDS)
            }
        } finally {
            try { nsd.stopServiceDiscovery(discovery) } catch (e: Exception) { /* already stopped */ }
        }
        return found.distinct()
    }
}
