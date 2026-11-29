# Wayne Ads on the Loopdesk WhatsApp number (Nov 2026)

Rule: one client = one WhatsApp number. A Loopdesk client's owner talks to Wayne Ads on the **Loopdesk number**, not a separate Wayne Ads number.

## Kaise chalta hai
1. **Bhejna:** Loopdesk client (orgs.hub_business_id set) ko jo bhi WhatsApp jaata hai (questions, preview, alerts, reports), wo Meta ko seedha nahi, Loopdesk ko jaata hai: `POST {HUB_API_URL}/api/hub/tools/wayne-ads/whatsapp/send`. Loopdesk business ke number se bhejta hai.
2. **Owner ka jawab:** Loopdesk owner ke ad wale messages yahan bhejta hai: `POST /api/hub/whatsapp/inbound`. Ye messages hain: humare buttons (`draft:…`, `alert:…`) aur ad chat chalte waqt owner ke typed jawab. Har send ke saath hum batate hain ki chat `open` hai ya `closed`, taaki Loopdesk owner ka agla message humein de ya apne assistant ko.
3. **Post se ad:** owner Loopdesk pe Google post / poster approve karke bolta hai "iska ad banao". Loopdesk `POST /api/hub/ads/from-post` bhejta hai (photo link, post ke words, budget). Hum draft banate hain, bas lead type aur location poochte hain, preview bhejte hain. **"Haan" ke bina kuch live nahi hota**, aur budget owner ke bataye number se upar nahi jaata.
4. **Result:** owner Loopdesk pe "is hafte ads ka result?" poochhe toh Loopdesk `GET /api/hub/ads/summary?days=7` se spend, leads, cost per lead leta hai.
5. **24 ghante ki window:** owner ne 24 ghante se kuch nahi likha toh Loopdesk pehle hi 409 (metaCode 131047) bata deta hai, aur hum approved template bhejte hain (`loopdesk_ads_alert`, `_preview`, `_report`, `_update`).

Sab tokens: HS256 with the same `HUB_SECRET` (= `HUB_SECRET_WAYNE_ADS` on Loopdesk). Hub → us: iss `regulars-hub`, aud `wayne-ads`. Us → hub: iss `wayne-ads`, aud `regulars-hub`. Single use, 2 minutes.

## Deploy
- `.env` mein `HUB_API_URL=https://app.loopdeskai.wayneesolutions.com` daalo, restart.
- Meta app (loopdeskai) ka WhatsApp webhook sirf Loopdesk pe rahe. Wayne Ads pe Loopdesk number ka webhook **mat** lagao.
- 4 templates Loopdesk ke WhatsApp account mein approve hone chahiye (Loopdesk Admin → WhatsApp templates se submit hote hain).
