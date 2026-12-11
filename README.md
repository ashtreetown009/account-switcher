# Account Switcher (Endcord plugin, experimental)

Adds a **Switch account** menu that calls Discord's own multi-account switching.
It never reads, stores or sends tokens.

## Install
1. In Endcord open **Settings > Endcord > Plugins** and tap **+**.
2. Paste: `https://raw.githubusercontent.com/YOUR_GITHUB_NAME/YOUR_REPO/main/`
3. Enable the plugin and reload Endcord.
4. Type `/switch-account` in any chat, or open the plugin's Settings.

## Notes
- Add a second account in Discord first (Settings > Accounts).
- If the menu shows "not found" in Status, tap **Scan modules**, then **Copy report** and open an issue with it.
- After editing `index.js`, update `hash` in `manifest.json`: `sha256sum index.js`
