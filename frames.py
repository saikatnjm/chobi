"""Seek-bar previews: a small picture of the frame where the mouse (or finger) is on the seek bar.

ffmpeg takes one frame: it seeks to the keyframe at or before t (-noaccurate_seek, no decoding up to t),
decodes it and scales it to 240 px JPEG (~2-6 KB).

ffmpeg reads the file through `RangeCache` (`/api/rcache`), not straight from the media server. Every
ffmpeg run would otherwise download the MKV header, the seek index (Cues, ~1 MB at the end of a long film)
and the first cluster again: measured 1-5 MB and 1-2 s per preview. With the cache only the first preview
pays for those; later ones download only the part of the file around their own keyframe (measured: 0.25-1.3 MB
and 0.2-0.7 s on 720p x264, 0.8-3 MB and 0.4-1.6 s on 1080p HEVC; the first one of a film 1-10 MB).
ffmpeg 8 reads a little past the keyframe whatever the options (-thread_queue_size, -skip_frame and -discard
were tried: no gain).

Light by design: one ffmpeg at a time (niced), pictures cached in memory (LRU), ranges cached in memory up to
CACHE_BYTES and only for the last two films.
"""

import collections
import os
import subprocess
import threading
import urllib.request

BLOCK = 128 * 1024          # cache granularity
FETCH_BLOCKS = 2            # fetch up to this many missing blocks in one request (256 KB)
SOCK_BUF = 64 * 1024        # small socket buffers on the ffmpeg <-> Chobi hop (see frame_cmd)
CACHE_BYTES = 48 * 1024 * 1024
KEEP_FILMS = 2
FRAME_TIMEOUT = 25
UA = "Chobi/2.0 (local media front end)"


class RangeCache:
    """Byte blocks of a few remote files, in memory, so repeated ffmpeg runs don't download them again."""

    def __init__(self, cap=CACHE_BYTES):
        self.cap = cap
        self.blocks = collections.OrderedDict()   # (url, index) -> bytes, least recently used first
        self.sizes = collections.OrderedDict()    # url -> total size, most recent last
        self.used = 0
        self.lock = threading.Lock()
        self.fetching = threading.Lock()          # one origin fetch at a time (one ffmpeg at a time anyway)
        self.fetched = 0                          # bytes downloaded from media servers (for tests and tuning)

    def size(self, url):
        with self.lock:
            if url in self.sizes:
                self.sizes.move_to_end(url)
                return self.sizes[url]
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=10) as r:
            total = r.headers.get("Content-Range", "").rsplit("/", 1)[-1]
            if r.status != 206 or not total.isdigit():
                raise OSError("server does not support byte ranges")
        with self.lock:
            self.sizes[url] = int(total)
            while len(self.sizes) > KEEP_FILMS:  # a new film: forget the oldest one's blocks
                old, _ = self.sizes.popitem(last=False)
                for k in [k for k in self.blocks if k[0] == old]:
                    self.used -= len(self.blocks.pop(k))
        return int(total)

    def _get(self, url, i):
        with self.lock:
            b = self.blocks.get((url, i))
            if b is not None:
                self.blocks.move_to_end((url, i))
            return b

    def _put(self, url, i, data):
        with self.lock:
            if (url, i) in self.blocks:
                return
            self.blocks[(url, i)] = data
            self.used += len(data)
            while self.used > self.cap and self.blocks:
                _, old = self.blocks.popitem(last=False)
                self.used -= len(old)

    def _fetch(self, url, i, size):
        """Download block i and the missing blocks right after it (one request)."""
        with self.fetching:
            if self._get(url, i) is not None:
                return
            n = 1
            while n < FETCH_BLOCKS and (i + n) * BLOCK < size and self._get(url, i + n) is None:
                n += 1
            start, end = i * BLOCK, min(size, (i + n) * BLOCK) - 1
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(req, timeout=15) as r:
                if r.status != 206:
                    raise OSError("range request ignored")
                data = r.read(end - start + 1)
            self.fetched += len(data)
            if len(data) != end - start + 1:
                raise OSError("short read from the server")
            for k in range(n):
                self._put(url, i + k, data[k * BLOCK:(k + 1) * BLOCK])

    def read(self, url, start, end):
        """Yield bytes start..end (inclusive), from memory or the server."""
        size = self.size(url)
        pos = start
        while pos <= end:
            i = pos // BLOCK
            b = self._get(url, i)
            if b is None:
                self._fetch(url, i, size)
                b = self._get(url, i)
                if b is None:  # evicted at once (tiny cap): serve straight from a fresh fetch
                    raise OSError("range cache too small")
            off = pos - i * BLOCK
            piece = b[off:off + (end - pos + 1)]
            if not piece:
                raise OSError("read past the end of the file")
            yield piece
            pos += len(piece)


CACHE = RangeCache()
_frames = collections.OrderedDict()  # (url, t) -> jpeg bytes
_frames_lock = threading.Lock()
_one = threading.Semaphore(1)        # one ffmpeg at a time: previews must never slow playback down


def frame_cmd(src, t, ffmpeg="ffmpeg"):
    """ffmpeg command: the keyframe at or before t, 240 px wide, JPEG on stdout.
    ffmpeg asks for "bytes=X-" (to the end) and stops reading once it has its frame. With the default loopback
    buffers (they grow to several MB) Chobi would have fetched megabytes nobody reads; a 64 KB receive
    buffer keeps the read-ahead small."""
    return [ffmpeg, "-nostdin", "-v", "error", "-threads", "1", "-recv_buffer_size", str(SOCK_BUF),
            "-noaccurate_seek", "-ss", f"{max(0.0, t):.3f}", "-i", src, "-map", "0:V:0", "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "6",
            "-f", "image2", "-c:v", "mjpeg", "pipe:1"]


def _nice():
    try:
        os.nice(10)
    except OSError:
        pass


def frame(url, src, t, ffmpeg):
    """JPEG of the frame near t. `url` keys the cache; `src` is what ffmpeg reads (the /api/rcache URL)."""
    key = (url, round(t, 1))
    with _frames_lock:
        if key in _frames:
            _frames.move_to_end(key)
            return _frames[key]
    with _one:
        with _frames_lock:  # asked again while waiting for our turn
            if key in _frames:
                return _frames[key]
        try:
            r = subprocess.run(frame_cmd(src, t, ffmpeg), stdin=subprocess.DEVNULL, capture_output=True,
                               timeout=FRAME_TIMEOUT, preexec_fn=_nice if os.name == "posix" else None)
        except subprocess.TimeoutExpired as e:
            raise OSError("the server took too long") from e
    if r.returncode or not r.stdout.startswith(b"\xff\xd8"):
        raise OSError("ffmpeg could not read a frame: " + (r.stderr or b"").decode("utf-8", "replace")[-200:])
    with _frames_lock:
        _frames[key] = r.stdout
        while len(_frames) > 400:
            _frames.popitem(last=False)
    return r.stdout
