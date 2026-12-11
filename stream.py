"""Read-ahead cache ("Smooth playback").

Browsers keep only ~10-30 s of video in hand, so a BDIX server that slows down for a
moment makes playback stop. With smooth playback on, the player reads the video from
Chobi (`/api/stream`) instead of the server, and Chobi keeps ONE connection to the
server downloading well ahead of where you are watching (READ_AHEAD, default 250 MB)
into a sparse file under cache/stream/. Seeking just moves the download.

Small on disk, only the movie you are watching:
- what you have already watched is freed as you go: everything more than KEEP_BEHIND
  (50 MB) behind you is punched out of the file (Linux fallocate), so one movie uses
  about READ_AHEAD + KEEP_BEHIND (~300 MB) at most, however long it is;
- starting another movie deletes the cache of every movie nobody is playing, and a
  movie's cache is deleted 10 minutes after its player closes.

- Range requests are served from what is already on disk; a reader waits (max 30 s)
  for bytes that are still coming.
- The downloader follows the reader that last needed new data; it pauses when it is
  READ_AHEAD past that point and continues as playback moves on.
- BUDGET (default 1 GB) is a last safety cap; the folder is emptied when Chobi starts.

Settings (environment): CHOBI_READAHEAD_MB (250), CHOBI_KEEP_BEHIND_MB (50), CHOBI_STREAM_CACHE_GB (1).
"""

import ctypes
import hashlib
import os
import shutil
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

CHUNK = 256 * 1024
READ_AHEAD = int(os.environ.get("CHOBI_READAHEAD_MB", "250")) * 1024 * 1024
KEEP_BEHIND = int(os.environ.get("CHOBI_KEEP_BEHIND_MB", "50")) * 1024 * 1024
BUDGET = int(float(os.environ.get("CHOBI_STREAM_CACHE_GB", "1")) * 1024 ** 3)
IDLE_DELETE = 600  # seconds after the player closes before a movie's cache is deleted
KEEP_ENDS = 2 * 1024 * 1024  # never free the first/last 2 MB (headers, seek index): seeks stay instant
MIN_FREE = 4 * 1024 * 1024   # free in pieces of at least this size
DIR = Path(os.environ.get("CHOBI_DATA") or Path(__file__).resolve().parent) / "cache" / "stream"
UA = "Chobi/2.0 (local media front end)"
WAIT = 30  # seconds a reader waits for missing bytes before giving up
IDLE_STOP = 20  # seconds without any open request (player closed) before downloading stops
# fallocate(PUNCH_HOLE | KEEP_SIZE) frees bytes inside a file; Linux only (glibc and musl).
try:
    _fallocate = ctypes.CDLL(None, use_errno=True).fallocate
    _fallocate.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int64, ctypes.c_int64]
except (OSError, AttributeError):
    _fallocate = None


def _punch(path, start, length):
    if not _fallocate or length <= 0:
        return False
    fd = os.open(path, os.O_RDWR)
    try:
        return _fallocate(fd, 3, start, length) == 0
    finally:
        os.close(fd)


CTYPES = {"mkv": "video/x-matroska", "mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm",
          "avi": "video/x-msvideo", "mov": "video/quicktime", "ts": "video/mp2t"}


class Stream:
    def __init__(self, url):
        self.url = url
        self.key = hashlib.sha1(url.encode()).hexdigest()[:20]
        # One file per Stream: a new Stream for the same URL (the old one failed while a request was still
        # reading it) must not truncate the file under that reader.
        self.path = DIR / f"{self.key}-{os.urandom(3).hex()}.part"
        self.cv = threading.Condition()
        self.ranges = []        # sorted, merged [start, end) byte ranges that are on disk
        self.target = 0         # where the latest blocked/active reader is
        self.head = None        # next byte the downloader will write (None = idle)
        self.restart = False
        self.failed = None
        self.errors = 0
        self.rate = 0.0         # bytes/s, smoothed
        self.readers = 0
        self.active = {}        # reader id -> its current position; the newest reader steers
        self.next_id = 0
        self.last_use = time.time()
        self.thread = None
        self.size, ext = self._probe(), url.rsplit(".", 1)[-1].lower()
        self.ctype = CTYPES.get(ext, "application/octet-stream")
        DIR.mkdir(parents=True, exist_ok=True)
        with open(self.path, "wb") as f:
            f.truncate(self.size)  # sparse: takes disk space only as bytes arrive

    def _probe(self):
        req = urllib.request.Request(self.url, headers={"User-Agent": UA, "Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=10) as r:
            total = r.headers.get("Content-Range", "").rsplit("/", 1)[-1]
            if r.status != 206 or not total.isdigit():
                raise OSError("server does not support byte ranges")
            return int(total)

    # -- byte ranges (call with self.cv held) ---------------------------------
    def _covered(self, pos):
        """End of the on-disk run that contains pos, or pos if pos isn't on disk."""
        for s, e in self.ranges:
            if s <= pos < e:
                return e
            if s > pos:
                break
        return pos

    def _first_missing(self, pos):
        end = self._covered(pos)
        return end if end > pos else pos

    def _add(self, s, e):
        merged = []
        for a, b in sorted(self.ranges + [[s, e]]):
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        self.ranges = merged

    def _remove(self, s, e):
        out = []
        for a, b in self.ranges:
            if b <= s or a >= e:
                out.append([a, b])
                continue
            if a < s:
                out.append([a, s])
            if b > e:
                out.append([e, b])
        self.ranges = out

    def _trim(self):
        """Free what is already watched: bytes more than KEEP_BEHIND behind every open reader."""
        low = min(list(self.active.values()) + [self.target])
        cut = low - KEEP_BEHIND
        for a, b in [r[:] for r in self.ranges]:
            s, e = max(a, KEEP_ENDS), min(b, cut, self.size - KEEP_ENDS)
            if e - s >= MIN_FREE and _punch(self.path, s, e - s):
                self._remove(s, e)

    def cached_bytes(self):
        return sum(e - s for s, e in self.ranges)

    # -- downloader -------------------------------------------------------------
    def _want(self, pos, rid=None):
        """A reader is at pos: steer the downloader there if it is fetching somewhere else.
        Only the newest open request steers: browsers keep an old request open after a seek,
        and letting both steer would make the downloader jump back and forth."""
        if rid is not None:
            self.active[rid] = pos
            if rid != max(self.active):
                return
        self.target = pos
        self.last_use = time.time()
        nxt = self._first_missing(pos)
        if self.head is not None and nxt != self.head and nxt < self.size:
            self.restart = True
        if self.thread is None or not self.thread.is_alive():
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()
        self.cv.notify_all()

    def _run(self):
        while True:
            with self.cv:
                start = self._first_missing(self.target)
                idle = self.readers == 0 and time.time() - self.last_use > IDLE_STOP
                if start >= self.size or start - self.target >= READ_AHEAD or idle:
                    self.head = None
                    if self.readers == 0 and time.time() - self.last_use > 120:
                        self.thread = None
                        return  # nobody watching: stop quietly
                    self.cv.wait(timeout=5)
                    continue
                self.restart, self.head = False, start
            try:
                self._fetch(start)
                self.errors = 0
            except (OSError, urllib.error.URLError) as e:
                with self.cv:
                    self.errors += 1
                    self.head = None
                    if self.errors >= 5:
                        self.failed = f"server stopped sending ({e.__class__.__name__})"
                        self.cv.notify_all()
                        self.thread = None
                        return
                time.sleep(min(8, self.errors * 1.5))

    def _fetch(self, start):
        req = urllib.request.Request(self.url, headers={"User-Agent": UA, "Range": f"bytes={start}-"})
        with urllib.request.urlopen(req, timeout=15) as r, open(self.path, "r+b") as f:
            if r.status != 206:
                raise OSError("range request ignored")
            pos, t0, freed_at = start, time.time(), start
            while True:
                with self.cv:
                    if (self.restart or pos >= self.size or pos - self.target >= READ_AHEAD or self._covered(pos) > pos
                            or (self.readers == 0 and time.time() - self.last_use > IDLE_STOP)):
                        return  # steered elsewhere, far enough ahead, already have it, or the player is gone
                data = r.read(CHUNK)
                if not data:
                    return
                f.seek(pos)
                f.write(data)
                # Readers use their own file handle: the bytes must reach the OS before the range is marked
                # as on disk. A small piece (the end of the file, or a short network read) otherwise sat in
                # Python's 8 KB write buffer and readers got zeros from the sparse file (a broken picture).
                f.flush()
                now = time.time()
                with self.cv:
                    self._add(pos, pos + len(data))
                    pos += len(data)
                    self.head = pos
                    inst = len(data) / max(now - t0, 1e-3)
                    self.rate = inst if not self.rate else self.rate * 0.8 + inst * 0.2
                    if pos - freed_at >= 16 * 1024 * 1024:  # every 16 MB, free what is far behind
                        self._trim()
                        freed_at = pos
                    self.cv.notify_all()
                t0 = now

    # -- readers ----------------------------------------------------------------
    def read(self, start, end):
        """Yield the bytes start..end (inclusive), waiting for the downloader when needed."""
        pos = start
        with self.cv:
            self.readers += 1
            rid = self.next_id = self.next_id + 1
        try:
            with open(self.path, "rb") as f:
                while pos <= end:
                    with self.cv:
                        self._want(pos, rid)
                        deadline = time.time() + WAIT
                        while True:
                            avail = self._covered(pos)
                            if avail > pos:
                                break
                            if self.failed:
                                raise OSError(self.failed)
                            left = deadline - time.time()
                            if left <= 0:
                                raise TimeoutError("waited too long for the server")
                            self.cv.wait(min(left, 1))
                    n = min(avail, end + 1, pos + CHUNK) - pos
                    f.seek(pos)
                    data = f.read(n)
                    if not data:
                        raise OSError("cache read failed")
                    yield data
                    pos += len(data)
        finally:
            with self.cv:
                self.readers -= 1
                self.active.pop(rid, None)
                if self.active:  # hand steering back to the newest request still open
                    self._want(self.active[max(self.active)])
                self.last_use = time.time()

    def info(self):
        with self.cv:
            return {"size": self.size, "ranges": [list(r) for r in self.ranges], "rate": int(self.rate * 8),
                    "target": self.target, "ahead": self._covered(self.target) - self.target,
                    "downloading": self.head is not None, "failed": self.failed}


_streams = {}
_lock = threading.Lock()


def get(url):
    with _lock:
        s = _streams.get(url)
        if s and not s.failed:
            return s
    s = Stream(url)  # probes the server outside the lock
    with _lock:
        # A new movie started: drop the cache of every movie nobody is playing right now.
        for other in list(_streams.values()):
            if other.url != url and other.readers == 0:
                _drop(other)
        _streams[url] = s
        _evict(keep=s)
    return s


def _drop(s):
    _streams.pop(s.url, None)
    try:
        s.path.unlink()
    except OSError:
        pass


def find(url):
    with _lock:
        return _streams.get(url)


def _evict(keep):
    """Keep the cache under BUDGET: drop least recently used movies nobody is reading."""
    total = sum(s.cached_bytes() for s in _streams.values())
    for s in sorted(_streams.values(), key=lambda x: x.last_use):
        if total <= BUDGET:
            break
        if s is keep or s.readers:
            continue
        total -= s.cached_bytes()
        _streams.pop(s.url, None)
        try:
            s.path.unlink()
        except OSError:
            pass


def housekeeping():
    """Run every minute: free watched parts, delete closed movies, keep under budget."""
    with _lock:
        for s in list(_streams.values()):
            if s.readers == 0 and (s.failed or time.time() - s.last_use > IDLE_DELETE):
                _drop(s)
            else:
                with s.cv:
                    s._trim()
        if _streams:
            _evict(keep=None)


def reset():
    """Empty the cache folder (at start-up: in-memory range maps are gone after a restart)."""
    shutil.rmtree(DIR, ignore_errors=True)
    DIR.mkdir(parents=True, exist_ok=True)
