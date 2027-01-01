package com.dragontoons

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class DragontoonsPlugin : Plugin() {
    override fun load(context: Context) {
        DragontoonsSettings.init(context)
        DragontoonsHlsProxy.init(context)
        registerMainAPI(DragontoonsProvider())
        openSettings = { ctx -> DragontoonsSettings.show(ctx) }
    }
}
