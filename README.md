# Chobi

**ছবি**: one fast, simple library for the free BDIX movie servers. Search every server at once, browse with real posters, and play in the browser. If a server is down or a file won't play, Chobi tries the next copy.

```bash
git clone https://github.com/<you>/chobi.git
cd chobi
python3 server.py
```

Then open **http://127.0.0.1:8090/**. You need Python 3.8 or newer and nothing else (on Windows, use `python server.py`). The first start builds the movie index, which takes about 10 seconds.

## Run with Docker

```bash
docker compose up -d
```

Then open **http://localhost:8090/**; phones and TVs on the same Wi-Fi use `http://<this PC's IP>:8090/`. It starts automatically with Docker (`restart: unless-stopped`), so it stays on as long as the PC is on.

- Your server list, movie index, posters, subtitles and watch history live in the `chobi-data` volume, so they survive updates and restarts.
- To update after a `git pull`: `docker compose up -d --build`.
- Logs: `docker compose logs -f`. To stop: `docker compose down` (add `-v` to also delete your data).
- Without Compose: `docker build -t chobi . && docker run -d --name chobi -p 8090:8090 -v chobi-data:/data --restart unless-stopped chobi`.

The container still needs to reach the BDIX servers, so run it on a machine on your BDIX-connected network.

## Watching on your phone, TV or another computer

Chobi has to run on a device inside a network that can reach the BDIX servers (for example, your home Wi-Fi on a BDIX-connected ISP). Other devices then open it in a browser:

```bash
python3 server.py --bind 0.0.0.0
```

It prints an address such as `http://192.168.1.107:8090/`; open that on your phone or smart TV browser. To keep it always on, run it on something that stays powered: an old laptop, a Raspberry Pi, or an Android phone with [Termux](https://termux.dev) (`pkg install python git`, then the same commands).

`--bind 0.0.0.0` has no password, so only use it on your own home network. (With Docker, `docker compose up -d` already listens on your Wi-Fi.)

On a phone Chobi works like a streaming app: a tab bar at the bottom, the top bar slides away while you scroll, and the player goes full screen in landscape. Tap to show the controls, double-tap the left or right side to jump 10 seconds (keep tapping to jump more). In Chrome, use **⋮ → Add to Home screen** to get a Chobi icon.

### From anywhere, as an installed app (Tailscale)

[Tailscale](https://tailscale.com) (free for personal use) connects your phone to your PC privately, with nothing opened to the internet:

1. Install Tailscale on the PC and on the phone, and sign in to the same account on both.
2. On the PC: `sudo tailscale serve --bg 8090`. It prints an address like `https://your-pc.tail1234.ts.net` (turn on *HTTPS certificates* in the Tailscale admin page if it asks).
3. Open that address on the phone, then **⋮ → Install app**: Chobi opens full screen with its own icon. The same address works at home and outside.

Away from home, keep **Smooth playback** on (the default): the video then comes through your PC, because the BDIX servers only answer inside your ISP. Your home upload speed sets the limit, so 720p is the safe choice outside.

### Why not GitHub Pages?

GitHub Pages can host this repository's code, but it can't run Chobi for watching:

1. **No server.** Pages only serves fixed files. Chobi needs `server.py` to read the media servers, build the movie index, make poster thumbnails, find subtitles and remember what you watched.
2. **Browsers block it.** A github.io page is HTTPS, while the BDIX servers are plain HTTP on private addresses (such as 172.16.x.x). Browsers refuse to load HTTP video, posters or listings into an HTTPS page, and block public websites from reaching private-network addresses.
3. **BDIX is local.** The servers are only reachable inside BD ISP networks, so a public page couldn't stream from them anyway.

So the setup is: **code on GitHub, Chobi running on a device at home, and every phone or TV in the house watching through it.**

## What you get

- **Ratings:** every poster shows its IMDb rating and Rotten Tomatoes score (about 18,000 of the library's movies have them), and Movies can be sorted by *Top rated*. Data comes from IMDb's free dataset and Wikidata, refreshed in the background.
- **Movies:** one search box across every server. It ignores dots, underscores and typos ("dark.knight", "interstelar"). Filter by genre, year, language, category and quality. Rows for latest movies, IMDb Top 250 and more.
- **My list:** save a movie for later with **+ My list** on its page (or the + on a poster when you hover it), or save a whole TV series from its folder in Browse. It has its own menu item and tab, and a row on For you. The list is kept on your PC, so your phone sees the same list.
- **For you:** *Continue watching* remembers the show, the episode and the minute you stopped at. Finished movies and episodes move to a separate *Watched* list with its own menu item (or mark one yourself), and posters show a ✓ or how far you got. Suggestions follow the genres you like (default: mostly thriller and action, sometimes comedy and romance; click a genre chip to change it).
- **Subtitles:** press **CC** to search OpenSubtitles, SubSource and BanglaSubtitle at once for English and Bangla subtitles, and apply one with a click. Subtitles made for your exact file are listed first, ad lines are removed, and if the words come early or late you can fix it: tap the line you just heard and every line moves to match, tap another line later if it slowly drifts again (Chobi then fixes the speed too), or use ±0.1 s / ±1 s and the **G**/**H** keys like VLC. Chobi remembers the fix for that movie. Turn on *Auto-add* and your language is added by itself whenever a video starts. You can also add your own `.srt`/`.vtt` file.
- **Every language and sound format in the browser:** pick the audio track (Hindi, English, Tamil…) in the player menu, and AC3/DTS sound plays too. Chobi's ffmpeg changes only the sound and leaves the picture alone, so it uses about 1% of the PC. Chobi remembers your language for the next movie.
- **Lucid mode:** a sharper, slightly more colourful picture (player menu or press V).
- **Seek-bar previews:** hover the seek bar (or drag it on a phone) to see a small picture of that moment (needs ffmpeg, included in the Docker image).
- **Player:** seek bar, volume, speed, audio tracks where the browser allows, picture-in-picture, full screen, keyboard shortcuts (space/K, J/L, arrows, F, M, C, G/H, V, 0–9), resume, and the next episode starting by itself after a 10-second countdown. Smart buffering: when the server is slow, the player waits for a proper cushion instead of stuttering, shows the server's speed against what the file needs, and offers a smaller copy. A *Surprise me* button picks a random movie. Files the browser can't play (HEVC/x265, AC3/DTS audio) open in VLC with one click.
- **Sites:** a separate menu of streaming websites (Bioscope+, Bongo and iflix to start). Add your own, or paste a whole list of links at once; your list stays on your PC.
- **Browse:** every folder on every server, including TV series, games and software.
- **Servers:** add any server by domain or IP (h5ai indexes or ordinary Apache/nginx folder listings). Its movies join the same library, and the same movie on two servers becomes two copies of one card.

## Light by design

- The app shell is about 45 KB gzipped (one HTML page, one JS file, one CSS file). It uses no frameworks and no web fonts.
- Posters become ~20 KB thumbnails and load only when they scroll into view. Turn them off with the **Posters** button.
- The movie index (~33,000 files) is about 675 KB gzipped. Repeat visits only revalidate it (~300 bytes).
- **Smooth playback** (on by default): Chobi downloads up to 250 MB ahead of where you are watching, so the video keeps going when a server slows down, and seeking stays about one second. It only keeps the movie you are watching, and frees the part you've already seen as you go, so it uses about 300 MB of disk at most; it's deleted 10 minutes after you close the player or as soon as you start another movie. You can turn it off in the player menu. Downloads and VLC links always come straight from the original server.

## For developers and AI agents

Read **[AGENTS.md](AGENTS.md)**: architecture, rules, API and how to verify changes. Run the tests with `python3 -m unittest discover -s tests`.

## License

[MIT](LICENSE). Free to use, change and share; keep the copyright notice.

*Unofficial. Chobi only reads what the public servers already list.*
