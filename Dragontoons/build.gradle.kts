// Use an integer for CloudStream plugin version numbers.
version = 10

cloudstream {
    language = "en"
    description = "Dragontoons CloudStream extension"
    authors = listOf("Kusokohei")

    /**
     * Status int:
     * 0: Down
     * 1: Ok
     * 2: Slow
     * 3: Beta only
     */
    status = 3 // beta until playback is verified inside CloudStream

    tvTypes = listOf("Movie", "TvSeries", "Cartoon")

    iconUrl = "https://raw.githubusercontent.com/Kusokohei/Dragontoons/main/assets/icon.png"
}
