# Codeforces Friend Tracker

![Codeforces Friend Tracker](marquee-1400x560.png)

An unofficial Chrome extension (Manifest V3) that counts how many of your Codeforces friends solved the problem you're currently viewing and gives you a one-click **Open status** button.

## Features
- **Instant friend AC count** inside the problem sidebar (reads page 1 of the friends-filtered status table using your existing Codeforces login)
- **Zero setup required** — stay logged into Codeforces and open any problem page
- **Full URL coverage** — works on `problemset`, `contest`, `gym`, and `group` pages across both `codeforces.com` and `mirror.codeforces.com`
- **Seasonal verdict & language safe** — handles `"Happy New Year!"`, `"Merry Christmas!"`, `submissionverdict="OK"`, `.verdict-accepted`, and non-English interfaces
- **Automatic seasonal canvas animation (December 1 – January 5)** — hopping snowman with rotating mini-dialogues (including `"Happy New Year / 2027!"`) and a flying Santa sleigh with 3 galloping reindeer and a sparkling snow trail; normal clean panel the rest of the year; respects `prefers-reduced-motion`
- **Optional fallback** — local saved-handle list (`chrome.storage.local`) and one-time API friend import (API keys and secrets are never saved)

## Privacy & Security
- No backend, no servers, no analytics, no ads, and no tracking
- Minimal permissions (`storage` + `https://codeforces.com/*` for optional friend import)
- Never stores API keys or secrets (automatically deletes any legacy saved keys)
- Read the full policy in [PRIVACY.md](PRIVACY.md)

## Disclaimer
Unofficial extension — not affiliated with, endorsed by, or connected to Codeforces.

## License
See [LICENSE](LICENSE).
