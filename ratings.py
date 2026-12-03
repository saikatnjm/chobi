"""IMDb rating and Rotten Tomatoes Tomatometer for the library.

Two free, keyless sources, fetched in the background and cached under CHOBI_DATA:
- Wikidata: one SPARQL query per release year gives each film's English label,
  IMDb id and Tomatometer (cache/ratings_wd.tsv, refreshed every 30 days).
- IMDb's own dataset title.ratings.tsv.gz (free for personal, non-commercial use),
  kept only for the IMDb ids Wikidata knows (cache/imdb_ratings.tsv, every 7 days).
Titles are matched to the library like genres.py: normalised title, year +/- 1.

Only generic, anonymous downloads; nothing about the user or their library is sent.
Light on memory: both tables are plain TSV files that are streamed line by line, and
only rows for titles in the library are ever held in memory (a few thousand), so the
server stays small. The finished result is kept only as JSON/gzip bytes.
"""

import csv
import gzip
import io
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from genres import norm

CACHE_DIR = Path(os.environ.get("CHOBI_DATA") or Path(__file__).resolve().parent) / "cache"
WD_FILE = CACHE_DIR / "ratings_wd.tsv"      # "#built\t<ms>", then norm \t year \t tt \t rt
IMDB_FILE = CACHE_DIR / "imdb_ratings.tsv"  # "#built\t<ms>", then tt \t rating*10 \t votes
WD_MAX_AGE = 30 * 24 * 3600
IMDB_MAX_AGE = 7 * 24 * 3600
FIRST_YEAR = 1930
WORKERS = 3  # Wikidata asks for no more than a few parallel queries
ENDPOINT = "https://query.wikidata.org/sparql"
IMDB_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz"
UA = "Chobi/2.0 (local media front end; ratings)"
# Films only (adding other P31 types made each year ~6x slower). Q105584 = Rotten Tomatoes.
# Many famous films (Heat, The Dark Knight, Titanic) now only have a "mul" (all languages)
# label and no "en" one, so both are read.
QUERY = ('SELECT DISTINCT ?l ?imdb ?rt WHERE {{ ?f wdt:P31 wd:Q11424; wdt:P345 ?imdb; wdt:P577 ?d. '
         'FILTER(?d >= "{y}-01-01T00:00:00Z"^^xsd:dateTime && ?d < "{y1}-01-01T00:00:00Z"^^xsd:dateTime) '
         '?f rdfs:label ?l. FILTER(LANG(?l) IN ("en", "mul")) '
         'OPTIONAL {{ ?f p:P444 ?st. ?st ps:P444 ?rt; pq:P447 wd:Q105584. }} }}')
TT = re.compile(r"tt\d+$")


def parse_wd_csv(text, year):
    """Wikidata CSV -> sorted rows [norm(label), year, "tt...", tomatometer or None].
    Rotten Tomatoes scores come as "73%" (Tomatometer) or "7.1/10" (average rating);
    only the percentages are kept, the highest if there are several."""
    best = {}
    for row in csv.DictReader(io.StringIO(text)):
        tt = (row.get("imdb") or "").strip()
        n = norm(row.get("l"))
        if not n or not TT.match(tt):
            continue
        rt = None
        v = (row.get("rt") or "").strip()
        if v.endswith("%"):
            try:
                rt = int(float(v[:-1]))
            except ValueError:
                rt = None
        k = (n, tt)
        old = best.get(k)
        if k not in best or (rt is not None and (old is None or rt > old)):
            best[k] = rt
    return sorted(([n, year, tt, rt] for (n, tt), rt in best.items()), key=lambda r: (r[0], r[2]))


def parse_imdb_tsv(stream, wanted, as_iter=False):
    """title.ratings.tsv (binary stream, already decompressed lazily) -> {tt: [rating*10, votes]},
    keeping only ids in `wanted`. Reads line by line so the file never sits in memory whole;
    as_iter=True yields (tt, [r10, votes]) instead of building a dict."""
    def gen():
        for line in io.TextIOWrapper(stream, encoding="utf-8", errors="replace"):
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3 or parts[0] not in wanted:
                continue
            try:
                yield parts[0], [int(round(float(parts[1]) * 10)), int(parts[2])]
            except ValueError:
                continue
    return gen() if as_iter else dict(gen())


def match(rows, imdb, movies):
    """{"normtitle|year": [imdb10, votes, rt, tt]} for library groups that have a year.
    Same title within +/- 1 year; the exact year wins, then the film with more votes."""
    by_title = {}
    for n, y, tt, rt in rows:
        by_title.setdefault(n, []).append((y, tt, rt))
    out = {}
    for m in movies:
        y = m.get("y")
        if not y:
            continue  # browser key would be "title|", too ambiguous to rate
        n = norm(m.get("t"))
        key = f"{n}|{y}"
        if key in out:
            continue
        best = None
        for cy, tt, rt in by_title.get(n, ()):
            d = abs(cy - y)
            if d > 1:
                continue
            r10, votes = imdb.get(tt) or (0, 0)
            rank = (d, -votes)
            if best is None or rank < best[0]:
                best = (rank, [r10, votes, rt, tt])
        if best:
            out[key] = best[1]
    return out


def _built_of(path):
    """The build time on the first line of a cache file ("#built\t<ms>")."""
    try:
        with open(path, encoding="utf-8") as f:
            first = f.readline().split("\t")
        return int(first[1]) if first[0] == "#built" else 0
    except (OSError, ValueError, IndexError):
        return 0


def _lines(path):
    """Stream a cache file's data lines as lists of fields."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.startswith("#"):
                yield line.rstrip("\n").split("\t")


class _Writer:
    """Write a TSV cache file to a temp name and swap it in only when complete."""

    def __init__(self, path):
        self.path, self.tmp = path, path.with_suffix(".tmp")
        path.parent.mkdir(parents=True, exist_ok=True)
        self.f = open(self.tmp, "w", encoding="utf-8")
        self.built = int(time.time() * 1000)
        self.f.write(f"#built\t{self.built}\n")
        self.n = 0

    def row(self, *fields):
        self.f.write("\t".join("" if v is None else str(v) for v in fields) + "\n")
        self.n += 1

    def commit(self):
        self.f.close()
        self.tmp.replace(self.path)

    def abort(self):
        self.f.close()
        self.tmp.unlink(missing_ok=True)


class _Counter(io.RawIOBase):
    """Counts bytes read from a response (for download sizes in the log)."""

    def __init__(self, raw):
        self.raw, self.n = raw, 0

    def readable(self):
        return True

    def readinto(self, b):
        data = self.raw.read(len(b))
        self.n += len(data)
        b[:len(data)] = data
        return len(data)


class Ratings:
    def __init__(self):
        self.wd_built = _built_of(WD_FILE)
        self.imdb_built = _built_of(IMDB_FILE)
        self.building = False
        self.error = ""
        self.done = 0
        self.total = 0
        self.tried = 0  # last build start; a failing network shouldn't trigger a build per request
        self.lock = threading.Lock()
        self.match_lock = threading.Lock()
        self.matched = (None, None, None, None)  # (cache key, {"built"}, raw json, gzip)

    @property
    def built(self):
        return max(self.wd_built, self.imdb_built)

    def status(self):
        return {"building": self.building, "done": self.done, "total": self.total, "error": self.error}

    def ensure_fresh(self):
        now = time.time()
        if now - self.tried < 600:
            return
        if now - self.wd_built / 1000 > WD_MAX_AGE or now - self.imdb_built / 1000 > IMDB_MAX_AGE:
            self.start()

    def start(self):
        with self.lock:
            if self.building:
                return
            self.building = True
            self.tried = time.time()
        threading.Thread(target=self._build, daemon=True).start()

    # -- downloads ---------------------------------------------------------
    def _fetch_year(self, year):
        q = QUERY.format(y=year, y1=year + 1)
        url = ENDPOINT + "?" + urllib.parse.urlencode({"query": q})
        req = urllib.request.Request(url, headers={"Accept": "text/csv", "User-Agent": UA,
                                                   "Accept-Encoding": "gzip"})
        with urllib.request.urlopen(req, timeout=120) as r:
            body = r.read()
            size = len(body)
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
        return parse_wd_csv(body.decode("utf-8", "replace"), year), size

    def _year(self, year):
        try:
            try:
                return self._fetch_year(year)
            except Exception:  # noqa: BLE001 - Wikidata times out now and then: one retry
                time.sleep(5)
                return self._fetch_year(year)
        except Exception as e:  # noqa: BLE001
            self.error = f"{year}: {e.__class__.__name__}"
            return None, 0
        finally:
            self.done += 1

    def _build_wd(self, years):
        """Fetch every year and write rows straight to disk; a failed year keeps last month's rows."""
        out = _Writer(WD_FILE)
        got, size, failed = 0, 0, set()
        with ThreadPoolExecutor(WORKERS) as ex:
            for year, (res, n) in zip(years, ex.map(self._year, years)):
                size += n
                if res is None:
                    failed.add(year)
                    continue
                got += 1
                for r in res:
                    out.row(*r)
        if not got:
            out.abort()
            return False
        if failed and WD_FILE.exists():
            for r in _lines(WD_FILE):
                if len(r) == 4 and r[1].isdigit() and int(r[1]) in failed:
                    out.row(*r)
        out.commit()
        self.wd_built = out.built
        print(f"ratings: Wikidata {got}/{len(years)} years, {out.n} rows, {size / 1e6:.1f} MB downloaded", flush=True)
        return True

    def _build_imdb(self):
        wanted = {r[2] for r in _lines(WD_FILE) if len(r) == 4}
        req = urllib.request.Request(IMDB_URL, headers={"User-Agent": UA})
        out = _Writer(IMDB_FILE)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                counter = _Counter(r)
                with gzip.GzipFile(fileobj=io.BufferedReader(counter, 1 << 16)) as gz:
                    for tt, (r10, votes) in parse_imdb_tsv(gz, wanted, as_iter=True):
                        out.row(tt, r10, votes)
        except BaseException:
            out.abort()
            raise
        out.commit()
        self.imdb_built = out.built
        print(f"ratings: IMDb {out.n} ratings kept, {counter.n / 1e6:.1f} MB downloaded", flush=True)

    def _build(self):
        try:
            self.error = ""
            now = time.time()
            wd_stale = now - self.wd_built / 1000 > WD_MAX_AGE
            years = list(range(FIRST_YEAR, time.localtime().tm_year + 2)) if wd_stale else []
            self.done, self.total = 0, len(years) + 1  # +1: the IMDb download
            if years:
                self._build_wd(years)
            if WD_FILE.exists() and self.wd_built:
                try:
                    self._build_imdb()
                except Exception as e:  # noqa: BLE001 - keep the older IMDb file
                    self.error = f"IMDb: {e.__class__.__name__}"
            elif not self.error:
                self.error = "Wikidata: no data"
            self.done = self.total
        finally:
            self.building = False

    # -- library match -----------------------------------------------------
    def for_library(self, movies):
        """{"built": ms, "ratings": {"normtitle|year": [imdb10, votes, rt or None, "tt..."]}}, or None
        while there is nothing to match yet."""
        m = self._matched(movies)
        return json.loads(m[2]) if m else None

    def payload(self, movies):
        """({"built": ms}, json bytes, gzip bytes) for the HTTP handler, or None."""
        m = self._matched(movies)
        return (m[1], m[2], m[3]) if m else None

    def _matched(self, movies):
        if not self.wd_built or not movies or not WD_FILE.exists():
            return None
        key = (self.wd_built, self.imdb_built, movies.get("built"))
        with self.match_lock:
            if self.matched[0] == key:
                return self.matched
            lib = {}
            for m in movies.get("movies") or ():
                if m.get("y"):
                    lib.setdefault(norm(m.get("t")), set()).add(m["y"])
            # Stream the big tables; hold only rows for titles that are in the library.
            rows = []
            for r in _lines(WD_FILE):
                if len(r) != 4 or r[0] not in lib or not r[1].isdigit():
                    continue
                y = int(r[1])
                if any(abs(y - ly) <= 1 for ly in lib[r[0]]):
                    rows.append((r[0], y, r[2], int(r[3]) if r[3] else None))
            need = {r[2] for r in rows}
            imdb = {}
            if IMDB_FILE.exists():
                for r in _lines(IMDB_FILE):
                    if len(r) == 3 and r[0] in need:
                        imdb[r[0]] = (int(r[1]), int(r[2]))
            res = {"built": self.built, "ratings": match(rows, imdb, movies.get("movies") or ())}
            raw = json.dumps(res, separators=(",", ":")).encode()
            del rows, imdb, res, lib
            self.matched = (key, {"built": self.built}, raw, gzip.compress(raw, 6))
            return self.matched
