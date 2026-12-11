# AGENTS.md — working on Chobi

This is the single source of truth for AI coding agents (Claude Code, Codex, Gemini CLI, Copilot, Cursor, Aider, …) and for humans. `CLAUDE.md`, `GEMINI.md` and `.github/copilot-instructions.md` only point here, so keep everything in this file.

## What Chobi is

Chobi (ছবি, "picture/movie" in Bangla) is a small local web app for the free BDIX FTP/media servers in Bangladesh. It puts the movies from many servers into one fast, searchable library with posters, plays them in a YouTube-style browser player, and falls back to another copy when a server is down or a format won't play.

- Runs locally: `python3 server.py`, then open http://127.0.0.1:8090/. Use `--bind 0.0.0.0` so phones and TVs on the same Wi-Fi can use it.
- It **cannot** be a static site (GitHub Pages and similar): it needs `server.py`, and browsers block HTTP/private-network media from HTTPS pages. Don't try to make the UI work without the local server.
- The owner is on a slow connection (about 7.7 Mbps down, with upload bufferbloat). **Keep it lightweight and fast.** That is the main product requirement.
- The owner does **not** control the media servers. Never change or write to them; the app only reads public listings.
- The owner asked for **simple, no extra features**. Don't add features nobody asked for.

## Hard rules

1. **No dependencies.** Python 3.8+ standard library only, plus vanilla JS/CSS with no npm, no build tools and no frameworks. Pillow and ffmpeg are optional (used for poster thumbnails if present) and must stay optional.
2. **Video only goes through Chobi via the read-ahead cache or audio mode.** With Smooth playback on (default), the player reads `/api/stream` (`stream.py`) so Chobi can download ahead; with it off, or if the cache fails, the player uses the original server URL. Audio mode (`/api/remux`, `remux.py`) copies the video untouched and only converts one audio track; **never transcode video** (measured: ~40 % of this PC's CPU and ~570 MB RAM for 1080p, vs ~1 % / 60 MB for audio only). Download, copy-link and VLC links always use the original URL. Never send video across the internet (tunnels, CDNs): the cache is for this PC and its home network.
3. **Stay light.** The app shell is currently ~45 KB gzipped in 3 requests (HTML, `app.js`, `app.min.css`). Check sizes after changes (see Verify). No web fonts, no CDNs, no images in the UI (icons are an inline SVG sprite).
4. **Be gentle with the servers.** Cache listings (`list_cache`), crawl with a small worker pool (`movies.WORKERS = 4`), and rebuild the index at most once a day.
5. **Local only.** The server binds to 127.0.0.1 by default. Mutating endpoints (POST/DELETE) require `Content-Type: application/json` and a same-origin `Origin`, so other websites can't drive them. Keep that.
6. **Privacy.** Watch history stays in `cache/history.json` on this machine. The only internet requests are the anonymous Wikidata genre query (`genres.py`), the Wikidata per-year IMDb-id/Rotten-Tomatoes queries and IMDb's public `title.ratings.tsv.gz` dataset (`ratings.py`) and, when the user opens the subtitle panel, searches on OpenSubtitles.org, SubSource and BanglaSubtitle.com with the title/year/episode (OpenSubtitles also gets the file's hash) (`subs.py`). Don't add analytics or other third-party calls.
7. **Paths:** h5ai expects rawurlencode-style paths. Always pass paths through `norm_path()` (server) and keep hrefs encoded end to end; decode only for display (`D.dec`).

## Phones

The owner watches on a phone too, and it must feel as smooth as a streaming app. At ≤ 760 px the top menu is replaced by a bottom tab bar (`.tabbar` in index.html: Movies, For you, My list, Watched, Browse, More → Sites/Servers); the top bar has no blur there and slides away on scroll down (`main.js`); tapping the active tab scrolls to the top. On touch screens (`pointer: coarse`) the player shows big centre buttons (`.pl-mid`), a tap toggles the controls (never pauses), a double tap on either half seeks ±10 s (streaks add up), and opening the player goes full screen + landscape. Hover effects are switched off for `hover: none`. `manifest.webmanifest` + `icon-*.png` make it installable (needs HTTPS, e.g. `tailscale serve`). Test phone changes with the browser pane's mobile preset and synthetic `PointerEvent`s with `pointerType: 'touch'`.

## Layout

```
server.py        HTTP server + API, server registry (sources.json), adapters, posters, playback resolve
movies.py        Movie index crawler + title/year/quality/language parser (cache/movies.json)
genres.py        Genre lookup from Wikidata, matched to the index (cache/genres.json)
ratings.py       IMDb rating + Rotten Tomatoes per movie: Wikidata (IMDb id, Tomatometer) + IMDb dataset, TSV caches, streamed
links.json       Default bookmarks for the Sites page (Bioscope+, Bongo, iflix); the user's own list lives in DATA/links.json
stream.py        Read-ahead cache for Smooth playback: sparse files in cache/stream/, Range serving, budget
remux.py         Audio mode: ffprobe track list + ffmpeg (video copy, one audio track → AAC) as fragmented MP4; max 3 processes
frames.py        Seek-bar previews: one keyframe → 240 px JPEG (ffmpeg), via an in-memory range cache of the file
subs.py          Online subtitles (English + Bangla) from OpenSubtitles.org: search, hash match, download, ad cleanup
sources.json     Servers to use (edited by the Servers page or by hand)
static/
  index.html     Shell + inline SVG icon sprite
  app.css        All styles (served minified as /app.min.css)
  js/            Modules, served concatenated + minified as /app.js, in JS_ORDER (server.py)
    core.js      Shared helpers on window.CHOBI: api(), store, norm(), history, genres, episodeInfo()
    movies.js    Movies page: search, filters, Netflix-style rows, poster grid, detail sheet
    foryou.js    For you: Continue watching + genre-weighted suggestions
    mylist.js    My list page (#/mylist), its For you row, and every + / ✓ My list button
    player.js    Video player: controls, subtitles (server + your own file), audio, fallback, resume, next episode
    browse.js    Browse any folder on any server (TV series, games, software)
    servers.js   Add/remove servers, rebuild index
    sites.js     Sites page: bookmarks to streaming websites (open in a new tab; paste a whole list at once)
    main.js      Hash router, theme, global shortcuts
    signature.js The maker's signature in the browser console (loaded last; console only)
cache/           Generated: movies.json, genres.json, history.json, mylist.json, thumbs/, subs/, stream/ (safe to delete)
Dockerfile       python:3.13-alpine + Pillow; runs as uid 1000, data in the /data volume (CHOBI_DATA)
compose.yaml     `docker compose up -d` → port 8090, named volume chobi-data, restart unless-stopped
tests/           python3 -m unittest discover -s tests
```

**Data location:** everything Chobi writes (`sources.json`, `cache/`) goes under `CHOBI_DATA` (default: the project folder; `/data` in Docker). On first start in an empty data folder, the bundled `sources.json` is copied there. New code that writes files must use `DATA` (server.py) or the `CHOBI_DATA` pattern used for `CACHE` in movies.py, genres.py and subs.py.

## How it works

**Servers (`sources.json`, `load_registry()`):** each source becomes categories `{section, name, host, href}`. A *host id* is a short string: the last octet for 172.16.50.x (e.g. `7`), otherwise `<source-id>-<n>`. Types:
- `dhakaflix`: parses the portal page (`portal` URL) for category links; the hosts behind it are h5ai.
- `h5ai`: listings via `POST /_h5ai/public/index.php` (`action=get&items[href]=…&items[what]=1`); server-side search via `search[pattern]`.
- `autoindex`: plain Apache/nginx/lighttpd/Python HTML listings, parsed by `parse_autoindex()`.

**Movie index (`movies.py`):** crawls only categories in section `Movies`. Folder rules (`_classify`): year groups like `(1995)`, `2001`, `(1995) & Before` recurse; collections (`(1962-2015)`, "Collection", "Filmography") recurse; plain names at the top of a category (e.g. "Japanese Language") recurse as language/sub groups; anything else is a movie. `parse_name()` turns `Ace Ventura-When Nature Calls (1995) 720p [Dual Audio]` into title/year/quality/tags/language. A full crawl of DhakaFlix is ~240 requests and ~10 s. If a folder fails twice, the previous index's entries for it are kept.

**Payload to the browser:** `/api/movies` sends compact rows (`MovieIndex.json_bytes()`, documented in `movies.js expand()`), gzipped, with an ETag, so a repeat visit is a ~300-byte 304.

**Grouping & search (client, `movies.js`):** rows group by `norm(title)|year` (the same movie in 720p and 1080p, or on two servers, becomes one card with several *copies*). Search tokens ignore case, accents, dots and underscores, also match year and quality tokens, and fall back to edit-distance-1 fuzzy matching when nothing matches. `D.norm()` (JS) and `genres.norm()` (Python) **must stay identical**.

**Playback:** `#/watch?t=<title>&v=<host>|<href>&v=…&k=<groupKey>`. The player calls `/api/resolve`, which lists each copy's folder, picks the largest video file and checks copies in order until one answers, reading 256 KB of the first working one to measure the server's real speed (`bps`). On a decode/network error or a 20 s stall the player tries the next copy (wrapping around). Browsers can't play HEVC/x265 or AC3/DTS audio, so the player detects that and offers VLC (`/api/play.m3u`). Copy order (`movies.playOrder`): online hosts first, then x264 before HEVC when the browser lacks HEVC, then the preferred quality (default 720p).

**Smooth playback / read-ahead cache (`stream.py`, `/api/stream`):** browsers keep only ~10-30 s of video in hand, so the player reads through Chobi instead. One connection per movie downloads ahead of the reader into a sparse file (`cache/stream/<sha1>-<random>.part`, one per Stream so a replacement never truncates a file an old request still reads; disk use = bytes downloaded). Every write is flushed before its range is marked as on disk: readers use their own file handle, and unflushed bytes read back as zeros (a broken picture), up to `CHOBI_READAHEAD_MB` (250) past the read position. The owner wants the cache small and only for the movie being watched: bytes more than `CHOBI_KEEP_BEHIND_MB` (50) behind every open reader are freed with `fallocate(PUNCH_HOLE)` (Linux; first/last 2 MB kept for seeks), so a movie uses ~300 MB at most; starting another movie deletes every cache nobody is reading, and a closed movie's cache goes after 10 minutes; ranges on disk are tracked in memory, so the folder is emptied at start-up. Range requests are served from disk; a reader waits up to 30 s for missing bytes. Only the newest open request steers the downloader (Chrome keeps the old request open after a seek; letting both steer made seeks take ~10 s, now ~1 s). `CHOBI_STREAM_CACHE_GB` (1) is only a safety cap (`housekeeping()` every minute also trims and deletes). The player falls back to the direct URL once if the stream errors (`c.noStream`), resume keys use the original URL (`c.url`), and the grey seek-bar segment shows the cached run from `/api/stream/info`. Menu: Smooth playback On/Off (`readAhead`).

**Audio mode (`remux.py`, needs ffmpeg/ffprobe; in the Docker image):** browsers play only an MKV's first audio track and can't play AC3/EAC3/DTS (~40 % of the library is Dual Audio with Hindi first, ~15 % AC3). When a copy loads, the player fetches `/api/probe`; if the language you chose last time (`audioLang`) is another track, or the first track isn't browser-playable, it switches to `/api/remux`, which copies the video and converts that one track to AAC stereo (~5 % of one core, ~60 MB RAM). The Audio section of the player menu lists every track. In this mode the `<video>` clock restarts at every seek, so **always use `T()` / `DUR()` / `seekTo()` in player.js** (movie time), never `v.currentTime`/`v.duration` directly. ffmpeg starts at the keyframe before `t` (0.3-8 s earlier) and the stream clock starts ~0.08 s before it; the player asks `/api/probe?…&t=` for the real start and corrects the clock and subtitle cues (`applyCueOffset`). **Lip sync:** Chrome plays the audio track sample after sample and ignores gaps in its timestamps (VLC does not), so the remuxed audio must have none. Two things caused sound that ran ahead of the lips: after a seek ffmpeg cut the audio exactly at `t` while the copied video starts at the keyframe before it (a silent gap of up to ~10 s that Chrome skipped), and the fragmented-MP4 muxer starts the audio track at 0 while the video starts at its first decode time (B-frame delay, ~0.083 s), so even from the start the sound was 60-90 ms early. `build_cmd` therefore uses `-noaccurate_seek` and `aresample=async=1:first_pts=N`, where `remux.audio_first_pts()` = (keyframe − t − reorder delay) × sample rate + 1024 AAC priming samples; the reorder delay is `has_b_frames / fps` from ffprobe. Measured against the source audio (Chrome-style sequential decode): within 0-14 ms at every seek point on x264, HEVC, AAC and AC3 files. If audio mode fails the player falls back to the original sound. The Docker image is ~190 MB larger because of ffmpeg (disk only).

**Seek-bar previews (`frames.py`, needs ffmpeg):** hovering the seek bar (PC) or dragging it (phone, `.pl-seek.drag`) shows a 200 px picture above the time. `/api/frame?host&href&t` runs ffmpeg with `-noaccurate_seek` (the keyframe at or before `t`, no decoding up to it), one at a time and niced, and caches 400 JPEGs (~3 KB each). ffmpeg does not read the media server directly but `/api/rcache` on Chobi itself, a Range proxy backed by `frames.RangeCache` (128 KB blocks in memory, 48 MB, last two films): otherwise every preview downloads the MKV header, the seek index (~1 MB at the end) and the first cluster again (1-5 MB each). Small socket buffers on that hop (64 KB) stop Chobi fetching megabytes ffmpeg never reads. Measured after the first preview of a film: 0.25-1.3 MB and 0.2-0.7 s on 720p x264, 0.8-3 MB on 1080p HEVC. The player asks at most one at a time, after the pointer rests 180 ms, in 10 s steps (2 s under 10 min), and not while the video is buffering. Controls stay visible while the pointer is on them.

**Lucid mode:** a CSS filter on the video (`url(#lucid)` 3×3 sharpen kernel in the index.html sprite + small contrast/saturation boost), toggled in the player menu or with V. Measured: no extra dropped frames.

**Smart buffering (`player.js`):** Chrome only reports ~3 s of `buffered` video for these MKV files and resumes a stalled video the moment a few frames arrive, so a slow server makes it stutter. Starting is immediate (`preload="auto"`). After a real stall (not a seek) the player pauses until `readyState` is 4 *and* a cushion of 2 s × stall count (max 12 s) has passed, then resumes. It shows the measured server speed next to the file's bitrate (size × 8 / duration) and offers a smaller copy when the server can't keep up; the same hint appears at start when the speed probe is already too slow. Don't base logic on `video.buffered` seconds (useless here), and don't pre-buffer while paused (Chrome barely fetches while paused).

**Watched:** `D.isDone(h)` = marked `done`, or into the credits (last 5 min / 7 % of anything over 10 min). The player sends `done` with every save; the detail sheet's "Mark as watched" saves a `key:<groupKey>` entry. The server keeps the 60 newest in-progress entries and up to 2000 watched ones. Continue watching shows in-progress items (one card per show) and finished episodes with an "Up next"; Watched has its own menu item and page (`#/watched`, `D.watched` in foryou.js, with a count badge and a search box) plus a row right under Continue watching on For you; posters show a ✓ (watched) or a progress bar (`D.hidx`).

**My list (watch later / favourites):** `cache/mylist.json` on the server (so the phone and the PC share it), newest first, max 1000. Items are movies (`id: key:<groupKey>`) or Browse folders such as a TV series (`id: f:<host>|<href>`), with title, year and poster folder so a card can be drawn even before the index loads. Buttons: the detail sheet ("My list" / "In My list"), the Browse folder bar, and a round +/✓ on posters (hover only; always visible on the My list page and row). Any element with `data-mylist="<id>"` is handled by one capture-phase click listener in `mylist.js` (it stops the poster link); `D.syncListBtns()` fixes buttons in cached HTML (Movies rows are cached), and `chobi:mylist` fires on every change.

**Subtitles:** the CC button opens the subtitle panel (`player.js renderSubs`). It holds:
- the loaded tracks, with sync tools for the showing track. Every cue keeps its original time (`_s0`/`_e0`); `layoutCues(t)` shows it at `a·original + b − st.cueOffset` (`t._a` = speed, `t._b` = delay, cueOffset = the audio-mode clock). ±0.1/±1 s buttons and the G/H keys change `b`; tapping a line in the "lines around now" list (`linesHtml`, built in movie time and sorted by `_s0`, because the browser re-sorts cues by shown time) sets `b` so that line starts now, and two taps ≥60 s apart also set `a` (accepted only between 0.85 and 1.15). `{a,b}` is saved per file + track label in `subsync:<url>|<label>` and restored when the track loads;
- online search, run automatically on open;
- "Add file from computer" (also drag-and-drop; converted in the browser, never uploaded).

`.srt`/`.vtt` files next to the video load via `/api/subtitle` (SRT→VTT on the server).

Online search (`subs.py`) merges three keyless sources in parallel, OpenSubtitles first. OpenSubtitles uses the legacy REST API `rest.opensubtitles.org/search/…` with `X-User-Agent: TemporaryUserAgent`. Path parameters must be in alphabetical order (`episode-`, `imdbid-`, `moviebytesize-`, `moviehash-`, `query-`, `season-`, `sublanguageid-`), and only one language per request (`eng`, `ben`). For each language it runs three steps:
1. A hash search: the OpenSubtitles hash needs only two 64 KB range reads from the BDIX server. These results are marked "Perfect sync".
2. A title search filtered by name and year (or season/episode).
3. A follow-up search by that movie's IMDb id.

Results whose name matches the video's release name are marked "Made for this file" and listed first. **SubSource** (`api.subsource.net/v1/…`, the site's own JSON API, undocumented): `POST movie/search` → match title + year (or `movie/imdb` with the IMDb id OpenSubtitles found) → `GET subtitles/<slug>?language=english|bengali` (series: `<slug>/season-N`, episodes matched from the release name, Bengali digits too) → download needs a fresh token from `GET subtitle/<link>` each time; files are zips. **BanglaSubtitle.com** (Bangla only): `wp-json/wp/v2/wpdmpro?search=` → `?wpdmdl=<id>` zip. Result links are `https://dl.opensubtitles.org/…`, `ss:<link>` or `bs:<id>`; `/api/subs/get` accepts only those. Error pages arrive as "200 OK" HTML and are rejected (never cached); zips are opened and the matching-episode or largest `.srt` is used. Ad cues and `<font>` tags are stripped, and files are cached in `cache/subs/`. `api.opensubtitles.com` is blocked by some BD ISPs (court-order page), podnapisi.net was unreachable, SubDL's API needs a key, and yifysubtitles/sub-scene sit behind Cloudflare challenges, so none of those are used. **Audio tracks:** only browsers with `video.audioTracks` (Safari) can switch; elsewhere the menu explains this and offers VLC.

**Posters:** `/api/poster?host&href=<folder>` picks the smallest real image in the folder, makes a 300 px WebP/JPEG thumbnail (Pillow, else ffmpeg, else the original), and caches it in `cache/thumbs/`. The client loads posters only near the viewport (IntersectionObserver in `movies.js`). Bump the `v:` query param in the poster URLs if the thumbnail format changes.

**Ratings (`ratings.py`):** Wikidata gives each film's IMDb id and Rotten Tomatoes Tomatometer (`P444` with qualifier `P447 = Q105584`; only values ending in `%`), one SPARQL query per release year (1930 → next year, 3 workers, ~6 min first time, refreshed monthly). Labels are read in `en` **and `mul`**: many famous films (The Dark Knight, Heat, Titanic) only have a language-neutral `mul` label now; `genres.py` uses the same filter. IMDb ratings come from IMDb's free dataset (`title.ratings.tsv.gz`, ~9 MB, weekly), kept only for ids Wikidata knows. Both caches are TSV (`cache/ratings_wd.tsv`, `cache/imdb_ratings.tsv`) and are **streamed** when matching: only rows for library titles are held in memory, and the result is kept as JSON/gzip bytes (a JSON version that loaded everything used ~150 MB extra; streaming uses ~7 MB). Matching is like genres: normalised title, year ±1, exact year first, then more votes; titles without a year are skipped. In the browser `D.ratings` (core.js) feeds the poster badges (IMDb yellow ★, RT tomato: red ≥ 60 %, green below), the detail line (links to imdb.com) and the "Top rated" sort.

**History & suggestions:** the player saves progress every 20 s, on pause and on close (`POST /api/history`, quietly: no page re-render). Episodes are detected from `S01E05`-style names (`D.episodeInfo`); when one ends the player counts down 10 s and plays the next file in the folder (Cancel stops it). The subtitle panel's "Auto-add" setting (`autoSub`: English/Bangla) searches and applies the best subtitle when a video starts. Suggestions score movies by the genre weights in the For you chips (default Thriller and Action "mostly", Comedy and Romance "sometimes"), plus small boosts for IMDb Top 250, recent years and 1080p, with a daily shuffle.

## API (all GET unless noted)

| Route | Purpose |
|---|---|
| `/api/portal` | Categories by section + host map |
| `/api/status` | Ping each host (cached 60 s) |
| `/api/list?host&href` | One folder (cached 3 min) |
| `/api/search?host&href&q` | h5ai recursive search |
| `/api/movies` · `/api/movies/status` · POST `/api/movies/reindex` | Movie index |
| `/api/genres` | `{genre: [groupKey…]}` for the library |
| `/api/ratings` | `{built, ratings: {groupKey: [imdb×10, votes, rt% or null, "tt…"]}}` (202 while building, ETag/304) |
| `/api/poster?host&href` | Poster thumbnail for a folder |
| `/api/resolve?v=host\|href…` | Find and test playable files |
| `/api/subtitle?host&href` | Subtitle file from the media server as WebVTT |
| `/api/subs/search?title&year&season&episode&host&file` | Online subtitles, English + Bangla, 3 sources merged |
| `/api/subs/get?link&enc` | Download one online subtitle as WebVTT |
| `/api/play.m3u?host&href&title` | Playlist file for VLC |
| `/api/stream?host&href` · `/api/stream/info?host&href` | Video through the read-ahead cache (Range) · what is cached |
| `/api/probe?host&href[&t]` | Duration, video codec, audio tracks (`i`, `lang`, `codec`, `ok`); with `t`, `start` = the keyframe ffmpeg will start from |
| `/api/frame?host&href&t` · `/api/rcache?host&href` | Seek-bar preview JPEG · the file through the preview range cache (Range; used by ffmpeg) |
| `/api/remux?host&href&audio&t` | Audio mode stream (video/mp4, no Range); a seek = a new request |
| `/api/history` · POST · DELETE `?id=` | Continue watching + Watched (`done`) |
| `/api/mylist` · POST · DELETE `?id=` | My list (watch later); POST again moves an item to the top |
| `/api/links` · POST · DELETE `?url=` | Sites page bookmarks |
| `/api/sources` · POST · DELETE `?id=` · `/api/detect?url=` | Manage servers |

## Adding a server

Easiest: open **Servers**, paste an address (domain or IP), press **Check**, tick folders and choose sections, then **Add**. By hand, append to `sources.json`:

```json
{ "id": "myserver", "name": "My Server", "type": "autoindex",
  "categories": [ { "section": "Movies", "name": "English Movies", "url": "http://10.0.0.10/Movies/English/" } ] }
```

Then **Rebuild now** on the Servers page (or `POST /api/movies/reindex`). A new server type needs an adapter branch in `list_dir()` (and `ping()`, `detect_server()`).

## Verify before you finish

```bash
python3 -m unittest discover -s tests
python3 server.py --port 8091   # in another terminal, then:
curl -s localhost:8091/app.js -o /tmp/chobi-app.js && node --check /tmp/chobi-app.js   # bundle must parse
curl -s -H 'Accept-Encoding: gzip' -o /dev/null -w '%{size_download}\n' localhost:8091/app.js   # keep app.js under ~37 KB gz
```

For container changes: `docker build -t chobi . && docker run --rm -p 8096:8090 -v chobi-test:/data chobi`, then check that `/api/movies/status` reaches `ready` and that a poster loads.

Then open the app and check: Movies search ("dark.knight", "interstelar"), a detail sheet, Play (Heat 1995 720p plays in Chrome), the CC panel (Heat 1995 has 40+ English and 1 Bangla result), For you, Browse, Servers. Check the browser console for errors. Use dark and light themes, and a phone-width window.

## Style

- JS: modern vanilla, IIFE per file, helpers from `window.CHOBI` (`const D = window.CHOBI`). Escape everything put into HTML with `D.esc`. Wrap storage access in `D.store`.
- CSS: tokens on `:root`, a dark theme via `prefers-color-scheme` and `[data-theme]`, one accent colour (`--accent`), generous spacing.
- Python: standard library only, small functions; upstream failures raise `UpstreamError` and become HTTP 502 JSON.
- Comments explain *why*, not what.
