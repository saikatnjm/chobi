"""Audio mode: play any audio track of a video in the browser.

Browsers play only the first audio track of an MKV, and Chrome can't decode AC3/EAC3/DTS.
ffmpeg copies the video untouched and turns ONE chosen audio track into AAC stereo, sent to
the browser as fragmented MP4 (~5 % of one core, ~60 MB RAM per playing movie). Video is
never transcoded. ffmpeg/ffprobe are optional: without them `available()` is False.
"""

import collections
import json
import math
import shutil
import subprocess
import threading

FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
BROWSER_AUDIO = {"aac", "mp3", "opus", "vorbis", "flac"}  # what every browser decodes natively
MAX_JOBS = 3              # a seek starts a new request; the oldest ffmpeg is killed beyond this
CHUNK = 64 * 1024
PROBE_TIMEOUT = 20
RW_TIMEOUT_US = "30000000"  # ffmpeg gives up on a server that stops sending (30 s), so it can't hang
AAC_PRIMING = 1024  # samples of silence ffmpeg's AAC encoder puts first; fragmented MP4 can't mark them to be skipped
PROBE_ENTRIES = ("format=duration:stream=index,codec_type,codec_name,channels,width,height,"
                 "has_b_frames,avg_frame_rate,r_frame_rate,sample_rate"
                 ":stream_tags=language,title:stream_disposition=default,attached_pic")


class RemuxError(Exception):
    pass


def available():
    return bool(FFMPEG and FFPROBE)


# ------------------------------------------------------------------- probing
def parse_probe(doc):
    """ffprobe JSON → {duration, video, audio: [{i, codec, lang, title, channels, default, ok}]}.
    `i` counts audio streams only, which is what `-map 0:a:<i>` uses."""
    streams = doc.get("streams") or []
    video, audio = None, []
    for s in streams:
        kind = s.get("codec_type")
        disp = s.get("disposition") or {}
        if kind == "video" and video is None and not disp.get("attached_pic"):  # skip cover art
            video = {"codec": s.get("codec_name") or "", "width": s.get("width") or 0,
                     "height": s.get("height") or 0, "delay": _reorder_delay(s)}
        elif kind == "audio":
            tags = {k.lower(): v for k, v in (s.get("tags") or {}).items()}
            codec = (s.get("codec_name") or "").lower()
            audio.append({"i": len(audio), "codec": codec, "lang": tags.get("language") or "",
                          "title": tags.get("title") or "", "channels": s.get("channels") or 0,
                          "default": bool(disp.get("default")), "ok": codec in BROWSER_AUDIO,
                          "rate": _int(s.get("sample_rate"))})
    try:
        duration = float((doc.get("format") or {}).get("duration"))
        duration = duration if math.isfinite(duration) else None
    except (TypeError, ValueError):
        duration = None
    return {"available": available(), "duration": duration, "video": video, "audio": audio}


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def _reorder_delay(s):
    """Seconds the copied video's first frame is shown after its decode time (B-frame reordering: frames × 1/fps).
    The MP4 starts at that decode time, so the picture begins at this delay (0.083 s for 2 frames at 24 fps)."""
    frames = _int(s.get("has_b_frames"))
    for key in ("avg_frame_rate", "r_frame_rate"):
        num, _, den = str(s.get(key) or "").partition("/")
        try:
            fps = float(num) / float(den or 1)
        except (ValueError, ZeroDivisionError):
            continue
        if 1 <= fps <= 240:
            return round(frames / fps, 4)
    return 0.0


def audio_first_pts(info, audio, start, keyframe):
    """aresample first_pts (in samples) that puts the converted audio on the same clock as the copied video.

    The MP4 muxer starts every track at 0: the video at its first decode time (the keyframe at or before `start`,
    minus the reordering delay) and the audio at its first sample. Without padding the sound came 60-90 ms early
    (and seconds early after a seek). Padding the audio with silence back to the video's first decode time, minus
    the encoder's priming samples, lines them up (measured within ~10 ms). None when the sample rate is unknown."""
    tracks = info.get("audio") or []
    rate = tracks[audio].get("rate") if audio < len(tracks) else 0
    if not rate:
        return None
    delay = (info.get("video") or {}).get("delay") or 0.0
    return round((keyframe - start - delay) * rate) + AAC_PRIMING


_probes = collections.OrderedDict()
_probe_lock = threading.Lock()


def probe(url):
    """Tracks of one video (cached per URL, LRU 200)."""
    if not FFPROBE:
        return {"available": False}
    with _probe_lock:
        if url in _probes:
            _probes.move_to_end(url)
            return _probes[url]
    cmd = [FFPROBE, "-v", "error", "-rw_timeout", RW_TIMEOUT_US, "-show_entries", PROBE_ENTRIES,
           "-of", "json", url]
    try:
        r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=PROBE_TIMEOUT)
        doc = json.loads(r.stdout or b"{}")
    except subprocess.TimeoutExpired as e:
        raise RemuxError("The server took too long to answer ffprobe") from e
    except ValueError as e:
        raise RemuxError("ffprobe gave no usable answer") from e
    if r.returncode or not doc.get("streams"):
        raise RemuxError("ffprobe could not read this file: " + _tail(r.stderr))
    res = parse_probe(doc)
    with _probe_lock:
        _probes[url] = res
        while len(_probes) > 200:
            _probes.popitem(last=False)
    return res


_keyframes = collections.OrderedDict()


def keyframe_before(url, t):
    """Cached: /api/probe?t and /api/remux ask for the same seek."""
    k = (url, round(t, 3))
    with _probe_lock:
        if k in _keyframes:
            return _keyframes[k]
    v = _keyframe_before(url, t)
    with _probe_lock:
        _keyframes[k] = v
        while len(_keyframes) > 100:
            _keyframes.popitem(last=False)
    return v


def _keyframe_before(url, t):
    """Where a remux from `t` really starts: with -c:v copy ffmpeg starts at the video keyframe at or
    before t (up to ~10 s earlier), and the browser's time 0 is that keyframe (minus ~0.1 s B-frame delay)."""
    if not FFPROBE or t <= 0:
        return 0.0
    # The first video packet after ffprobe's seek is the keyframe ffmpeg's own seek lands on (MKV: matched
    # 12 of 12 tests). If a demuxer lands after t instead, scan from 15 s earlier up to t (slower).
    for interval in (f"{t:.3f}%+#1", f"{max(0.0, t - 15):.3f}%{t + 0.001:.3f}"):
        cmd = [FFPROBE, "-v", "error", "-rw_timeout", RW_TIMEOUT_US, "-read_intervals",
               interval, "-select_streams", "V:0",
               "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", url]
        try:
            r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=PROBE_TIMEOUT)
        except subprocess.TimeoutExpired as e:
            raise RemuxError("The server took too long to answer ffprobe") from e
        best = parse_keyframes(r.stdout.decode("ascii", "replace"), t)
        if best is not None:
            return best
    return t


def parse_keyframes(text, t):
    """Last keyframe time ≤ t in ffprobe `packet=pts_time,flags` CSV, or None."""
    best = None
    for line in text.splitlines():
        pts, _, flags = line.strip().partition(",")
        try:
            v = float(pts)
        except ValueError:
            continue
        if "K" in flags and v <= t + 0.001:
            best = v
    return best


# ------------------------------------------------------------------- remuxing
def parse_args(q):
    """Validate ?audio=<i>&t=<seconds> → (int, float)."""
    a = (q.get("audio") or "0").strip()
    if not a.isdigit() or int(a) > 63:
        raise ValueError("audio must be a small audio track number")
    try:
        t = float(q.get("t") or 0)
    except ValueError:
        raise ValueError("t must be a number of seconds") from None
    if not math.isfinite(t) or not 0 <= t < 1e6:
        raise ValueError("t must be a non-negative number of seconds")
    return int(a), t


def build_cmd(url, audio, start=0.0, vcodec="h264", ffmpeg="ffmpeg", first_pts=None):
    """ffmpeg command: copy the first real video stream, audio track `audio` → AAC stereo, fragmented MP4 on stdout.
    0:V (capital) skips cover-art pictures that some MKVs carry as a video stream."""
    cmd = [ffmpeg, "-nostdin", "-v", "error", "-rw_timeout", RW_TIMEOUT_US]
    if start > 0:
        # The copied video must start at the keyframe before `start`. By default ffmpeg cuts the converted audio
        # exactly at `start`, which leaves a silent gap of up to ~10 s at the beginning. VLC respects timestamps;
        # Chrome plays audio back to back, so the sound ran that far ahead of the lips. -noaccurate_seek makes the
        # audio start at the same keyframe.
        cmd += ["-noaccurate_seek", "-ss", f"{start:.3f}"]
    # -map_chapters -1: MKV chapters would become an extra text track in the MP4.
    cmd += ["-i", url, "-map", "0:V:0", "-map", f"0:a:{audio}", "-map_chapters", "-1", "-c:v", "copy"]
    if vcodec == "hevc":
        cmd += ["-tag:v", "hvc1"]  # Safari/Chrome want hvc1 (ffmpeg's default hev1 won't play)
    if first_pts is not None:
        # Start the audio on the video's clock (audio_first_pts), and fill any gap in its timestamps with silence
        # (async=1), so audio that Chrome plays sample after sample stays in step for the whole movie.
        cmd += ["-af", f"aresample=async=1:first_pts={int(first_pts)}"]
    cmd += ["-c:a", "aac", "-ac", "2", "-b:a", "160k", "-f", "mp4",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1"]
    return cmd


_jobs = []  # running ffmpeg processes, oldest first
_jobs_lock = threading.Lock()


def _tail(b, n=400):
    return (b or b"").decode("utf-8", "replace").strip()[-n:]


def _stop(p):
    if p.poll() is None:
        p.terminate()
        try:
            p.wait(2)
        except subprocess.TimeoutExpired:
            p.kill()
    p.wait()  # reap: no zombies


class Job:
    """One running ffmpeg. Read with read() until b""; always call stop()."""

    def __init__(self, cmd):
        self.proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, bufsize=0)
        self.err = collections.deque(maxlen=40)
        # Drain stderr so a chatty ffmpeg can never block on a full pipe; keep the tail for errors.
        self.drain = threading.Thread(target=self._drain, daemon=True)
        self.drain.start()
        with _jobs_lock:
            _jobs.append(self.proc)
            old = _jobs[:-MAX_JOBS]
            del _jobs[:-MAX_JOBS]
        for p in old:  # replaced (a seek): SIGKILL now, its request then sees EOF and ends; reap off-thread
            p.kill()
            threading.Thread(target=p.wait, daemon=True).start()

    def _drain(self):
        try:
            for line in iter(self.proc.stderr.readline, b""):
                self.err.append(line)
        except (OSError, ValueError):
            pass

    def read(self):
        try:
            return self.proc.stdout.read(CHUNK) or b""
        except (OSError, ValueError):
            return b""

    def error(self):
        try:
            self.proc.wait(5)  # stdout ended; wait for the exit so the stderr tail is complete
        except subprocess.TimeoutExpired:
            pass
        self.drain.join(1)
        return _tail(b"".join(self.err)) or f"ffmpeg exited with code {self.proc.returncode}"

    def stop(self):
        with _jobs_lock:
            if self.proc in _jobs:
                _jobs.remove(self.proc)
        # Close our end first: ffmpeg blocked on a full pipe ignores SIGTERM, but dies on EPIPE at once.
        try:
            self.proc.stdout.close()
        except OSError:
            pass
        _stop(self.proc)
        self.drain.join(1)
        try:
            self.proc.stderr.close()
        except OSError:
            pass


def stop_all():
    """Server shutdown: kill every ffmpeg now."""
    with _jobs_lock:
        procs = list(_jobs)
        _jobs.clear()
    for p in procs:
        p.kill()
        p.wait()
