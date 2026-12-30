# Valenced plugins by Not Anomix

Add this repository in Valenced: **Settings > Valenced > Plugins > gear**, then paste:

    https://notanomix.github.io/valenced-plugins/index.json

Install a plugin, enable it, then open its **Settings**.

| Plugin | What it does | Service it calls (receives what you type, and your IP) |
| --- | --- | --- |
| Invite Inspector | Server details from an invite without joining | discord.com |
| Status Radar | Discord outage board and startup warning | discordstatus.com |
| Release Watch | Alerts for new GitHub releases | api.github.com |
| Minecraft Ping | Server status and favourites | api.mcsrvstat.us |
| Time Buddy | Friends' local time, weather, timestamps | open-meteo.com |

## Releasing an update

Raise `version` in that plugin's `manifest.json`, then push to `main`.
If you edit `shared/ui.tsx`, raise the version of every plugin.

Built from [valenced-plugin-template](https://github.com/Valenced/valenced-plugin-template).
