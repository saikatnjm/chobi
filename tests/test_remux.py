"""Audio mode (remux.py) tests: offline, no ffmpeg needed.
Run: python3 -m unittest discover -s tests"""

import shutil
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import remux  # noqa: E402

# Trimmed real ffprobe output of a "Dual Audio" MKV with a cover picture, plus an AC3 and a PCM track.
PROBE = {
    "streams": [
        {"index": 0, "codec_name": "mjpeg", "codec_type": "video", "width": 600, "height": 900,
         "disposition": {"default": 0, "attached_pic": 1}, "tags": {"filename": "cover.jpg"}},
        {"index": 1, "codec_name": "h264", "codec_type": "video", "width": 1280, "height": 528,
         "disposition": {"default": 1, "attached_pic": 0}, "tags": {}},
        {"index": 2, "codec_name": "ac3", "codec_type": "audio", "channels": 6,
         "disposition": {"default": 1}, "tags": {"language": "hin", "title": "Hindi DD 5.1"}},
        {"index": 3, "codec_name": "subrip", "codec_type": "subtitle", "disposition": {"default": 0},
         "tags": {"language": "eng"}},
        {"index": 4, "codec_name": "aac", "codec_type": "audio", "channels": 2,
         "disposition": {"default": 0}, "tags": {"LANGUAGE": "eng"}},
        {"index": 5, "codec_name": "pcm_s16le", "codec_type": "audio", "channels": 2, "disposition": {}},
    ],
    "format": {"duration": "10227.500000"},
}

URL = "http://172.16.50.14/A%20B/movie.mkv"


class ProbeTest(unittest.TestCase):
    def test_shape(self):
        res = remux.parse_probe(PROBE)
        self.assertEqual(res["duration"], 10227.5)
        self.assertIsInstance(res["duration"], float)
        self.assertEqual(res["video"], {"codec": "h264", "width": 1280, "height": 528})  # cover art skipped
        self.assertEqual([a["i"] for a in res["audio"]], [0, 1, 2])  # index among audio streams only
        self.assertEqual(res["audio"][0], {"i": 0, "codec": "ac3", "lang": "hin", "title": "Hindi DD 5.1",
                                           "channels": 6, "default": True, "ok": False})
        self.assertEqual(res["audio"][1]["lang"], "eng")  # tag names are case-insensitive
        self.assertEqual([a["ok"] for a in res["audio"]], [False, True, False])
        self.assertIn("available", res)

    def test_ok_flags(self):
        for codec, ok in [("aac", True), ("mp3", True), ("opus", True), ("vorbis", True), ("flac", True),
                          ("ac3", False), ("eac3", False), ("dts", False), ("truehd", False),
                          ("pcm_s24le", False)]:
            doc = {"streams": [{"codec_type": "audio", "codec_name": codec}]}
            self.assertEqual(remux.parse_probe(doc)["audio"][0]["ok"], ok, codec)

    def test_missing_fields(self):
        res = remux.parse_probe({"streams": [{"codec_type": "audio", "codec_name": "aac"}],
                                 "format": {"duration": "N/A"}})
        self.assertIsNone(res["duration"])
        self.assertIsNone(res["video"])
        self.assertEqual(res["audio"][0], {"i": 0, "codec": "aac", "lang": "", "title": "", "channels": 0,
                                           "default": False, "ok": True})

    def test_keyframes(self):
        csv = "597.333000,K__\n598.000000,___\n599.750000,K__\n600.100000,___\n603.583000,K__\n"
        self.assertEqual(remux.parse_keyframes(csv, 600), 599.75)
        self.assertEqual(remux.parse_keyframes(csv, 599.75), 599.75)
        self.assertIsNone(remux.parse_keyframes("601.0,K__\n", 600))
        self.assertIsNone(remux.parse_keyframes("", 600))


class ArgsTest(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(remux.parse_args({}), (0, 0.0))
        self.assertEqual(remux.parse_args({"audio": "1", "t": "600"}), (1, 600.0))
        self.assertEqual(remux.parse_args({"audio": "2", "t": "12.75"}), (2, 12.75))

    def test_invalid(self):
        for q in [{"audio": "-1"}, {"audio": "x"}, {"audio": "1.5"}, {"audio": "64"}, {"audio": "99999"},
                  {"t": "-1"}, {"t": "nan"}, {"t": "inf"}, {"t": "abc"}, {"t": "1e9"}]:
            with self.assertRaises(ValueError, msg=q):
                remux.parse_args(q)


class CommandTest(unittest.TestCase):
    def test_h264_from_start(self):
        cmd = remux.build_cmd(URL, 0, 0, "h264", "ffmpeg")
        self.assertEqual(cmd[0], "ffmpeg")
        self.assertNotIn("-ss", cmd)
        self.assertNotIn("-tag:v", cmd)
        self.assertEqual(cmd[cmd.index("-i") + 1], URL)
        self.assertEqual(cmd[-1], "pipe:1")
        maps = [cmd[i + 1] for i, a in enumerate(cmd) if a == "-map"]
        self.assertEqual(maps, ["0:V:0", "0:a:0"])
        self.assertEqual(cmd[cmd.index("-map_chapters") + 1], "-1")
        for pair in (["-c:v", "copy"], ["-c:a", "aac"], ["-ac", "2"], ["-b:a", "160k"], ["-f", "mp4"],
                     ["-movflags", "frag_keyframe+empty_moov+default_base_moof"], ["-nostdin"]):
            i = cmd.index(pair[0])
            self.assertEqual(cmd[i:i + len(pair)], pair)

    def test_hevc_audio_and_start(self):
        cmd = remux.build_cmd(URL, 1, 600.5, "hevc", "/usr/bin/ffmpeg")
        self.assertEqual(cmd[0], "/usr/bin/ffmpeg")
        self.assertEqual(cmd[cmd.index("-tag:v") + 1], "hvc1")
        self.assertEqual(cmd[cmd.index("-ss") + 1], "600.500")
        self.assertLess(cmd.index("-ss"), cmd.index("-i"))  # input seek: fast, ffmpeg uses HTTP ranges
        self.assertLess(cmd.index("-rw_timeout"), cmd.index("-i"))
        self.assertIn("0:a:1", cmd)
        self.assertNotIn("-c:v", cmd[cmd.index("-c:a"):])  # video is never transcoded
        self.assertEqual(cmd[cmd.index("-c:v") + 1], "copy")


@unittest.skipUnless(shutil.which("sh") and shutil.which("sleep"), "needs sh and sleep")
class JobTest(unittest.TestCase):
    """Process handling, with sh/sleep standing in for ffmpeg."""

    def test_output_then_eof(self):
        job = remux.Job(["sh", "-c", "printf hello"])
        try:
            self.assertEqual(job.read(), b"hello")
            self.assertEqual(job.read(), b"")
        finally:
            job.stop()
        self.assertIsNotNone(job.proc.returncode)  # reaped

    def test_no_output_gives_stderr_tail(self):
        job = remux.Job(["sh", "-c", "echo 'Invalid data found' >&2; exit 1"])
        try:
            self.assertEqual(job.read(), b"")
            self.assertIn("Invalid data found", job.error())
        finally:
            job.stop()

    def test_stop_kills_a_blocked_process(self):
        job = remux.Job(["sleep", "30"])
        t0 = time.time()
        job.stop()
        self.assertLess(time.time() - t0, 2.5)
        self.assertIsNotNone(job.proc.returncode)

    def test_cap_kills_oldest(self):
        jobs = [remux.Job(["sleep", "30"]) for _ in range(remux.MAX_JOBS + 1)]
        try:
            jobs[0].proc.wait(3)  # the oldest was killed when the 4th started
            self.assertEqual([j.proc.poll() is None for j in jobs[1:]], [True] * remux.MAX_JOBS)
        finally:
            for j in jobs:
                j.stop()


if __name__ == "__main__":
    unittest.main()
