"""Online subtitle search (English + Bangla). No account or API key needed.

Sources, searched in parallel and merged:
  * OpenSubtitles.org legacy REST API (main source, details below)
  * SubSource (api.subsource.net/v1, the site's own JSON API; holds the old Subscene
    archive, so lots of Bangla, including Korean/Asian dramas and TV episodes)
  * BanglaSubtitle.com (WordPress JSON; Bangla only)

OpenSubtitles: for each language we combine:
  1. a file-hash match (OpenSubtitles "moviehash": needs only the first and last
     64 KB of the video from the local BDIX server) -> subtitles made for this
     exact file, so they are in perfect sync;
  2. a title search, narrowed to the right movie (year) or episode, then a search
     by that movie's IMDb id for the complete list.
Downloads are gzipped .srt (OpenSubtitles) or zip files (the others); error pages are
rejected, subtitles are cleaned of inserted ad lines and converted to WebVTT. Results
and files are cached in cache/subs/.

(api.opensubtitles.com is blocked by some BD ISPs and podnapisi.net was
unreachable when this was written, so they are not used.)
"""

import concurrent.futures
import gzip
import hashlib
import json
import os
import re
import io
import struct
import time
import zipfile
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://rest.opensubtitles.org/search/"
UA = "TemporaryUserAgent"  # the public user agent the legacy REST API accepts
CACHE = Path(os.environ.get("CHOBI_DATA") or Path(__file__).resolve().parent) / "cache" / "subs"
LANGS = {"eng": "English", "ben": "Bangla"}
AD_RE = re.compile(r"osdb\.link|opensubtitles|watch online movies|advertise your product|subtitles by|"
                   r"api\.opensubtitles|www\.[a-z0-9-]+\.(com|net|org|link)", re.I)
SS_API = "https://api.subsource.net/v1/"
BS_API = "https://banglasubtitle.com/"
BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) Chobi/2.0"
SS_LANG = {"eng": "english", "ben": "bengali"}
BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_mem = {}
NOT_MOVIE_RE = re.compile(r"lyric|video song|full song|\bsong\b|trailer|teaser|featurette|making of", re.I)


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _get_json(path):
    req = urllib.request.Request(API + path, headers={"X-User-Agent": UA, "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.loads(r.read().decode("utf-8", "replace") or "[]")
    return data if isinstance(data, list) else []


def _seg(key, value):
    return f"{key}-{urllib.parse.quote(str(value).lower(), safe='')}"


def movie_hash(url, size=None):
    """OpenSubtitles hash: file size + sum of the 64-bit words of the first and last 64 KB."""
    def rng(a, b):
        req = urllib.request.Request(url, headers={"Range": f"bytes={a}-{b}", "User-Agent": "Chobi/2.0"})
        with urllib.request.urlopen(req, timeout=15) as r:
            total = r.headers.get("Content-Range", "").rsplit("/", 1)[-1]
            return r.read(65536), (int(total) if total.isdigit() else None)
    head, total = rng(0, 65535)
    size = size or total
    if not size or size < 131072 or len(head) < 65536:
        return None, size
    tail, _ = rng(size - 65536, size - 1)
    h = size
    for chunk in (head, tail[-65536:]):
        for (q,) in struct.iter_unpack("<Q", chunk[: len(chunk) // 8 * 8]):
            h = (h + q) & 0xFFFFFFFFFFFFFFFF
    return f"{h:016x}", size


def _row(x, exact_name):
    name = x.get("SubFileName", "")
    rel = (x.get("MovieReleaseName") or "").strip()
    stem = _norm(re.sub(r"\.[a-z0-9]{2,4}$", "", name, flags=re.I))
    return {
        "id": x.get("IDSubtitleFile"),
        "lang": x.get("SubLanguageID"),
        "name": name,
        "release": rel,
        "downloads": int(x.get("SubDownloadsCnt") or 0),
        "rating": float(x.get("SubRating") or 0),
        "hi": x.get("SubHearingImpaired") == "1",
        "cds": int(x.get("SubSumCD") or 1),
        "fmt": x.get("SubFormat", ""),
        "enc": x.get("SubEncoding", ""),
        "link": x.get("SubDownloadLink", ""),
        "movie": x.get("MovieName", ""),
        "year": x.get("MovieYear", ""),
        "imdb": x.get("IDMovieImdb", ""),
        # Same release name as our video file (allowing a ".en"-style suffix), e.g. Heat.1995.BrRip.720p.x264.YIFY
        "exact": bool(exact_name and stem and (stem == exact_name or stem.startswith(exact_name + " ") or
                                               (exact_name.startswith(stem) and len(stem) >= 0.85 * len(exact_name)))),
        "sync": x.get("MatchedBy") == "moviehash",
        "source": "OpenSubtitles",
    }


def _search_lang(lang, title, year, season, episode, mhash, size, file_stem):
    rows, ids = [], set()

    def add(items):
        for x in items:
            if x.get("SubFormat", "srt").lower() not in ("srt", "vtt", "sub", "txt") or x.get("IDSubtitleFile") in ids:
                continue
            if NOT_MOVIE_RE.search(x.get("SubFileName", "")):  # song lyrics, trailers, featurettes
                continue
            if season and (x.get("SeriesSeason") != str(season) or x.get("SeriesEpisode") != str(episode)):
                if x.get("MatchedBy") != "moviehash":
                    continue
            ids.add(x.get("IDSubtitleFile"))
            rows.append(_row(x, file_stem))

    if mhash and size:
        try:
            add(_get_json(f"moviebytesize-{size}/moviehash-{mhash}/sublanguageid-{lang}"))
        except Exception:  # noqa: BLE001
            pass
    try:
        if season:
            add(_get_json("/".join([_seg("episode", episode), _seg("query", title), _seg("season", season),
                                    f"sublanguageid-{lang}"])))
        else:
            found = _get_json(f"{_seg('query', title)}/sublanguageid-{lang}")
            nt = _norm(title)
            good = [x for x in found if _norm(x.get("MovieName")) == nt and
                    (not year or abs(int(x.get("MovieYear") or 0) - int(year)) <= 1)]
            imdb = next((x.get("IDMovieImdb") for x in good if x.get("IDMovieImdb")), None)
            if imdb:
                add(_get_json(f"imdbid-{imdb}/sublanguageid-{lang}"))
            add(good)
    except Exception:  # noqa: BLE001 - return what we have
        pass
    for r in rows:
        r["sync"] = r["sync"] or r["exact"]
    rows.sort(key=lambda r: (not r["exact"], not r["sync"], r["cds"] > 1, -r["downloads"]))
    return rows[:40]


def _json(url, body=None, timeout=15):
    h = {"User-Agent": BROWSER_UA, "Accept": "application/json"}
    data = None
    if body is not None:
        data, h["Content-Type"] = json.dumps(body).encode(), "application/json"
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace") or "null")


def _is_exact(name, file_stem):
    stem = _norm(re.sub(r"\.[a-z0-9]{2,4}$", "", name or "", flags=re.I))
    return bool(file_stem and stem and (stem == file_stem or stem.startswith(file_stem + " ") or
                                        (file_stem.startswith(stem) and len(stem) >= 0.85 * len(file_stem))))


def _episode_match(text, season, episode):
    """Does a release name like 'My.Mister.S01E05' or 'এপিসোড ০৫' point at this episode?"""
    t = (text or "").translate(BN_DIGITS).lower()
    m = re.search(r"s0*(\d+)\s*[ ._-]?e0*(\d+)\b", t)
    if m:
        return int(m.group(1)) == season and int(m.group(2)) == episode
    return bool(re.search(rf"(?:\be|\bep|episode|এপিসোড|পর্ব)\s*[.:-]?\s*0*{episode}\b", t))


def _subsource(title, year, season, episode, imdb_hint, file_stem):
    """Search SubSource by title (and year), or by IMDb id when the title search misses."""
    nt = _norm(title)
    want = "tvseries" if season else "movie"
    res = (_json(SS_API + "movie/search", {"query": title, "includeSeasons": True, "limit": 40}) or {}).get("results") or []
    hit = next((r for r in res if r.get("type") == want and _norm(r.get("title")) == nt and
                (season or not year or abs(int(r.get("releaseYear") or 0) - int(year)) <= 1)), None)
    slug = None
    if hit and season:
        sea = next((x for x in hit.get("seasons") or [] if x.get("season") == season), None)
        slug = sea and sea["link"].replace("/subtitles/", "").replace("/season=", "/season-")
    elif hit:
        slug = hit["link"].replace("/subtitles/", "")
    elif imdb_hint and not season:
        info = _json(SS_API + "movie/imdb", {"link": "tt%07d" % int(imdb_hint)}) or {}
        ids = [a.get("id") for a in info.get("alreadyAvailable") or [] if a.get("season") == 0]
        if ids:
            slug = ((_json(SS_API + f"movie/{ids[0]}") or {}).get("link") or "").replace("/subtitles/", "") or None
    if not slug:
        return []
    rows = []
    for lang, ss in SS_LANG.items():
        data = _json(SS_API + f"subtitles/{slug}?language={ss}&sort_by_date=false") or {}
        seen = set()
        for x in data.get("subtitles") or []:
            name = (x.get("release_info") or "").strip() or title
            if x.get("id") in seen or NOT_MOVIE_RE.search(name):
                continue
            if season and not _episode_match(name, season, episode):
                continue
            seen.add(x.get("id"))
            rows.append({"id": f"ss{x['id']}", "lang": lang, "name": name, "release": "", "downloads": 0,
                         "rating": {"good": 1, "mixed": 0.5}.get(x.get("rating"), 0), "hi": bool(x.get("hearing_impaired")),
                         "cds": 1, "fmt": "srt", "enc": "", "link": "ss:" + x["link"], "movie": title, "year": year or "",
                         "imdb": "", "exact": _is_exact(name, file_stem), "sync": False, "source": "SubSource"})
            if len([r for r in rows if r["lang"] == lang]) >= 25:
                break
    return rows


def _banglasubtitle(title, year, season, episode):
    """BanglaSubtitle.com titles look like 'Heat (1995) Bangla Subtitle' or 'My Mister Bangla Subtitle S01 E04'."""
    q = urllib.parse.urlencode({"search": title, "per_page": 30, "_fields": "id,title"})
    rows, nt = [], _norm(title)
    for x in _json(BS_API + "wp-json/wp/v2/wpdmpro?" + q) or []:
        name = re.sub(r"<[^>]+>", "", (x.get("title") or {}).get("rendered") or "")
        n = _norm(name)
        if not n.startswith(nt):
            continue
        if season:
            if not _episode_match(name.replace(" E", "E"), season, episode):
                continue
        elif year and not re.search(rf"\b{int(year)}\b", name):
            continue
        rows.append({"id": f"bs{x['id']}", "lang": "ben", "name": name, "release": "", "downloads": 0, "rating": 0,
                     "hi": False, "cds": 1, "fmt": "srt", "enc": "", "link": f"bs:{x['id']}", "movie": title,
                     "year": year or "", "imdb": "", "exact": False, "sync": False, "source": "BanglaSubtitle"})
    return rows[:10]


def search(title, year=None, season=None, episode=None, url=None, size=None, file_name=""):
    title = re.sub(r"\s*\(\d{4}\)\s*$", "", title or "").strip()
    if not title:
        raise ValueError("Type a title to search")
    key = json.dumps([title.lower(), year, season, episode, url, size])
    hit = _mem.get(key)
    if hit and time.time() - hit[0] < 86400:
        return hit[1]
    mhash = None
    if url:
        try:
            mhash, size = movie_hash(url, size)
        except Exception:  # noqa: BLE001 - hash is a bonus
            mhash = None
    stem = _norm(re.sub(r"\.[a-z0-9]{2,4}$", "", file_name or "", flags=re.I))
    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        futs = {lang: ex.submit(_search_lang, lang, title, year, season, episode, mhash, size, stem) for lang in LANGS}
        bs = ex.submit(_banglasubtitle, title, year, season, episode)
        ss_first = ex.submit(_subsource, title, year, season, episode, None, stem)
        results = {lang: f.result() for lang, f in futs.items()}
        sources = {"OpenSubtitles": True}
        try:
            ss = ss_first.result()
            if not ss and not season:  # title search missed: retry with the IMDb id OpenSubtitles found
                imdb = next((r["imdb"] for lang in LANGS for r in results[lang] if r.get("imdb")), None)
                ss = _subsource(title, year, season, episode, imdb, stem) if imdb else []
            sources["SubSource"] = True
        except Exception:  # noqa: BLE001 - one source failing must not hide the others
            ss, sources["SubSource"] = [], False
        try:
            bsr, sources["BanglaSubtitle"] = bs.result(), True
        except Exception:  # noqa: BLE001
            bsr, sources["BanglaSubtitle"] = [], False
    merged = []
    for lang in LANGS:
        seen = set()
        extra = [r for r in ss + bsr if r["lang"] == lang]
        extra.sort(key=lambda r: (not r["exact"], -r["rating"]))
        for r in results[lang] + extra:  # OpenSubtitles first (it knows downloads and file-hash matches)
            k = _norm(r["name"])
            if k in seen:
                continue
            seen.add(k)
            merged.append(r)
    out = {"title": title, "year": year, "season": season, "episode": episode, "hashed": bool(mhash),
           "sources": sources, "results": merged}
    _mem[key] = (time.time(), out)
    return out


def clean_srt(text):
    """Drop ad cues and HTML font tags; keep the rest untouched."""
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("﻿")
    blocks = re.split(r"\n\s*\n", text.strip())
    keep = [b for b in blocks if not AD_RE.search(b)]
    out = "\n\n".join(keep)
    out = re.sub(r"</?font[^>]*>", "", out, flags=re.I)
    return out + "\n"


def _fetch(url, ua):
    req = urllib.request.Request(url, headers={"User-Agent": ua})
    for attempt in range(2):  # sites now and then refuse a download; one quiet retry fixes most
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read(8 * 1024 * 1024)
        except OSError:
            if attempt:
                raise
            time.sleep(2)


def _from_zip(body, episode=None):
    """Pick the .srt inside a zip (the matching episode in a season pack, else the largest)."""
    with zipfile.ZipFile(io.BytesIO(body)) as z:
        subs = [i for i in z.infolist() if i.filename.lower().endswith((".srt", ".vtt")) and i.file_size < 8 * 1024 * 1024]
        if not subs:
            raise ValueError("No .srt file inside that download")
        if episode:
            ep = [i for i in subs if re.search(rf"e0*{episode}\b", i.filename.translate(BN_DIGITS), re.I)]
            subs = ep or subs
        return z.read(max(subs, key=lambda i: i.file_size))


def download(link, enc="", episode=None):
    """Fetch one subtitle (OpenSubtitles https link, 'ss:<SubSource link>' or 'bs:<BanglaSubtitle id>');
    return cleaned SRT text."""
    if link.startswith("ss:") and re.fullmatch(r"ss:[a-z0-9-]+/(?:season-\d+/)?[a-z_-]+/\d+", link):
        pass
    elif link.startswith("bs:") and link[3:].isdigit():
        pass
    else:
        p = urllib.parse.urlsplit(link)
        if p.scheme != "https" or p.netloc not in ("dl.opensubtitles.org", "www.opensubtitles.org"):
            raise ValueError("Not a supported subtitle link")
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / (hashlib.sha1(f"{link}|{episode or ''}".encode()).hexdigest()[:20] + ".srt")
    if f.exists():
        return f.read_text(encoding="utf-8")
    if link.startswith("ss:"):
        # A fresh one-time token is needed for each download.
        token = ((_json(SS_API + "subtitle/" + link[3:]) or {}).get("subtitle") or {}).get("download_token")
        if not token:
            raise ValueError("SubSource did not give a download link")
        body = _fetch(SS_API + "subtitle/download/" + token, BROWSER_UA)
    elif link.startswith("bs:"):
        body = _fetch(f"{BS_API}?wpdmdl={link[3:]}", BROWSER_UA)
    else:
        body = _fetch(link, UA)
    # Error pages arrive as "200 OK" HTML (e.g. "wrong vrf", quota): never treat those as subtitles.
    if body[:200].lstrip().lower().startswith((b"<!doctype", b"<html", b"<head", b"<?xml")):
        raise OSError("the subtitle site sent an error page instead of a file")
    if body[:2] == b"PK":
        body = _from_zip(body, episode)
    elif body[:2] == b"\x1f\x8b":
        body = gzip.decompress(body)
    text = None
    for codec in [c for c in (enc, "utf-8", "cp1252") if c]:
        try:
            text = body.decode(codec)
            break
        except (UnicodeDecodeError, LookupError):
            continue
    text = clean_srt(text if text is not None else body.decode("utf-8", "replace"))
    f.write_text(text, encoding="utf-8")
    return text
