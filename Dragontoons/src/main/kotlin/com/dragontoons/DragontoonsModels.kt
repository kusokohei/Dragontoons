// Models for JSON APIs captured on the source site. Not wired up — use them in load()/loadLinks() if useful.
package com.dragontoons

import com.fasterxml.jackson.annotation.JsonProperty

// GET https://raqjhhgnbyzmwksimyrp.supabase.co/rest/v1/comments?select=id%2Cuser_name%2Cbody%2Ccreated_at%2Cuser_badge%2Cparent_id&target_type=eq.show&target_slug=eq.  →  list at root (11 items)
data class CommentsItem(
    @JsonProperty("id") val id: String? = null,  // e.g. 17986a7f-c031-46de-a2d0-1e27317aa6b5
    @JsonProperty("user_name") val userName: String? = null,  // e.g. Jaswanth
    @JsonProperty("body") val body: String? = null,  // e.g. Bro it's available in anime salt multipl
    @JsonProperty("created_at") val createdAt: String? = null,  // e.g. 2026-11-20T04:11:17.313036+00:00
    @JsonProperty("user_badge") val userBadge: String? = null,  // e.g. 🌱|Newbie
    @JsonProperty("parent_id") val parentId: String? = null,  // e.g. 415acc0a-d30f-404b-901f-db0894902988
)

// GET https://raqjhhgnbyzmwksimyrp.supabase.co/rest/v1/rating_stats?select=avg_score%2Cvotes&target_type=eq.show&target_slug=eq.doraemon  →  list at root (1 items)
data class RatingStats2Item(
    @JsonProperty("avg_score") val avgScore: Double? = null,  // e.g. 8.7
    @JsonProperty("votes") val votes: Int? = null,  // e.g. 73
)

