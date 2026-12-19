// Use an integer for CloudStream plugin version numbers.
version = 3

cloudstream {
    language = "en"
    description = "Uncutmaza (uncutmaza.cc) CloudStream extension"
    authors = listOf("Kusokohei")

    /**
     * Status int:
     * 0: Down
     * 1: Ok
     * 2: Slow
     * 3: Beta only
     */
    status = 1

    // Adult site: "NSFW" makes CloudStream hide this extension until NSFW content is enabled in settings.
    tvTypes = listOf("NSFW")

    iconUrl = "https://www.google.com/s2/favicons?domain=uncutmaza.cc&sz=%size%"
}
