# WhatsApp templates (Loopdesk number, prefix `loopdesk`)

Within the 24h window we send interactive buttons. Outside it, Meta only allows approved templates. Submit these (category: UTILITY, language: English). Meta rejects a body that ends with a variable, so each ends with a short line:

| Name | Body | Buttons |
|---|---|---|
| `loopdesk_ads_alert` | `Wayne Ads alert: {{1}} Kya karein? Neeche Haan ya Na dabaiye.` | Quick reply: `Haan`, `Na` |
| `loopdesk_ads_preview` | `Aapka naya ad ready hai: {{1}} Launch ke liye Haan dabaiye, badlav ke liye Badlo.` | Quick reply: `Haan, launch karo`, `Badlo` |
| `loopdesk_ads_report` | `Weekly report: {{1}} Poori report Wayne Ads app mein dekhein.` | — |
| `loopdesk_ads_update` | `Wayne Ads update: {{1}} Koi sawaal ho toh yahin reply karein.` | — |

For Loopdesk clients (HUB_API_URL set) these are sent from the Loopdesk number by Loopdesk, so they must be approved in the Loopdesk WhatsApp account. Loopdesk's Admin → WhatsApp templates submits them with its own (lib/hub/tool-templates.ts).

The quick-reply payloads are set at send time (`alert:<id>:yes` and so on), so a single template covers every alert.
