# Privacy Policy — Codeforces Friend Tracker

**Last updated:** December 21, 2026

**Codeforces Friend Tracker** is an unofficial, free Chrome extension. It has **no developer backend, no servers, no analytics, no tracking, and no advertisements**.

## What data the extension handles

1. **Extension preferences (synced via Chrome):**
   - `autoCheck`, `useCodeforcesFriends`, `manualFallback`, and `scanCount` are stored using `chrome.storage.sync`.
2. **Optional saved friend handles (stored locally):**
   - Any handles you enter or import are stored only on your device using `chrome.storage.local`.
   - Any handles saved by older versions in `chrome.storage.sync` are automatically migrated to `chrome.storage.local` and removed from `chrome.storage.sync`.
3. **Optional Codeforces API key and secret (never stored):**
   - If you voluntarily use the "Import Codeforces friends with API key" feature in the popup, your key and secret are used only in memory in your browser to sign the `user.friends` request to `https://codeforces.com/api/user.friends`.
   - They are **never saved** and are cleared from the input fields after a successful import.
   - Any `apiKey` or `apiSecret` left in `chrome.storage.local` by an older version is automatically deleted on load.
4. **Current problem page URL and login state:**
   - On Codeforces problem pages (`problemset`, `contest`, `gym`, `group` on `codeforces.com` and `mirror.codeforces.com`), the extension reads the URL path to identify the problem and checks header link paths to see whether you are logged in.

## Network requests

The extension communicates **only** directly from your browser to Codeforces:

- Fetches the **first page** of the problem's friends-filtered accepted status page (`friends=on&verdict=OK&locale=en`) on the domain you are viewing using your existing browser session cookies.
- Optional saved-handle fallback: queries `contest.status` on the same origin for saved handles (paced at ~2.1s per handle).
- Optional API friend import: calls `https://codeforces.com/api/user.friends` using the key/secret you enter.

No data is transmitted to the developer or any third party.

## Limited Use & Data Deletion

- The developer cannot access, read, sell, or share any of your data.
- Follows the Chrome Web Store [Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use/) requirements.
- You can clear saved handles in the popup or delete all data by uninstalling the extension.

## Contact

- Support & issues: https://github.com/RishabhRaj120/Codeforces-Friends-Solved-Tracker/issues
