"""Read-ahead cache tests against a tiny local server that supports Range requests.
Run: python3 -m unittest discover -s tests"""

import os
import re
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import stream  # noqa: E402

DATA = os.urandom(3 * 1024 * 1024 + 123)


class RangeHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        start = int(m.group(1)) if m else 0
        end = int(m.group(2)) if m and m.group(2) else len(DATA) - 1
        body = DATA[start:end + 1]
        self.send_response(206 if m else 200)
        self.send_header("Content-Length", str(len(body)))
        if m:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(DATA)}")
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass


class ReadAhead(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), RangeHandler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/movie.mkv"
        cls.tmp = tempfile.TemporaryDirectory()
        stream.DIR = Path(cls.tmp.name)
        stream.READ_AHEAD = 1024 * 1024

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.tmp.cleanup()

    def read(self, s, a, b):
        return b"".join(s.read(a, b))

    def test_ranges_seeks_and_bytes(self):
        s = stream.get(self.url)
        self.assertEqual(s.size, len(DATA))
        self.assertEqual(s.ctype, "video/x-matroska")
        self.assertEqual(self.read(s, 0, 99_999), DATA[:100_000])
        self.assertEqual(self.read(s, 2_000_000, 2_100_000), DATA[2_000_000:2_100_001])  # seek forward
        self.assertEqual(self.read(s, len(DATA) - 500, len(DATA) - 1), DATA[-500:])     # end of file (cues)
        self.assertEqual(self.read(s, 50_000, 60_000), DATA[50_000:60_001])              # back into cached part
        self.assertIs(stream.get(self.url), s)  # one cache per file

    def test_merge_ranges(self):
        s = stream.get(self.url)
        with s.cv:
            s.ranges = []
            for a, b in [(10, 20), (30, 40), (20, 30), (50, 60), (5, 12)]:
                s._add(a, b)
            self.assertEqual(s.ranges, [[5, 40], [50, 60]])
            self.assertEqual(s._covered(35), 40)
            self.assertEqual(s._covered(45), 45)
            self.assertEqual(s._first_missing(6), 40)

    def test_frees_watched_part(self):
        old = (stream.KEEP_BEHIND, stream.KEEP_ENDS, stream.MIN_FREE)
        stream.KEEP_BEHIND, stream.KEEP_ENDS, stream.MIN_FREE = 512 * 1024, 0, 64 * 1024
        try:
            s = stream.get(self.url.replace("movie", "trim"))
            self.read(s, 0, len(DATA) - 1)  # "watch" the whole file
            used_before = os.stat(s.path).st_blocks * 512
            with s.cv:
                s.target = 2_500_000
                s._trim()
                self.assertGreater(s.ranges[0][0], 1_500_000)  # early part freed, the rest kept
            if stream._fallocate:
                self.assertLess(os.stat(s.path).st_blocks * 512, used_before - 1_000_000)
            self.assertEqual(self.read(s, 100_000, 200_000), DATA[100_000:200_001])  # comes back on rewind
        finally:
            stream.KEEP_BEHIND, stream.KEEP_ENDS, stream.MIN_FREE = old

    def test_new_movie_drops_others(self):
        a = stream.get(self.url.replace("movie", "aaa"))
        self.read(a, 0, 1000)
        b = stream.get(self.url.replace("movie", "bbb"))
        self.assertIsNone(stream.find(a.url))
        self.assertFalse(a.path.exists())
        self.assertIs(stream.find(b.url), b)

    def test_budget_evicts_idle_movies(self):
        old = stream.BUDGET
        try:
            first = stream.get(self.url)
            self.read(first, 0, 200_000)
            stream.BUDGET = 1  # anything cached is now over budget
            other = stream.get(self.url.replace("movie", "other"))
            self.assertIsNone(stream.find(self.url))  # idle movie dropped
            self.assertFalse(first.path.exists())
            self.assertIs(stream.find(other.url), other)
        finally:
            stream.BUDGET = old


if __name__ == "__main__":
    unittest.main()
