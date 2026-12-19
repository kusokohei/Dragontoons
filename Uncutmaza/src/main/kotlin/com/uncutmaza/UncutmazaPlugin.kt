package com.uncutmaza

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class UncutmazaPlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(UncutmazaProvider())
    }
}
