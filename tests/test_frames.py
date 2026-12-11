"""Seek-bar preview tests: the range cache (against a tiny local Range server) and the ffmpeg command.
Run: python3 -m unittest discover -s tests"""

import sys
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import frames  # noqa: E402
from test_stream import DATA, RangeHandler  # noqa: E402


class RangeCacheTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), RangeHandler)
        import threading
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/movie.mkv"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def read(self, c, a, b, url=None):
        return b"".join(c.read(url or self.url, a, b))

    def test_reads_and_reuses_blocks(self):
        c = frames.RangeCache()
        self.assertEqual(c.size(self.url), len(DATA))
        self.assertEqual(self.read(c, 1000, 400_000), DATA[1000:400_001])
        first = c.fetched
        self.assertEqual(self.read(c, 5000, 300_000), DATA[5000:300_001])  # all cached: nothing downloaded
        self.assertEqual(c.fetched, first)
        n = len(DATA)
        self.assertEqual(self.read(c, n - 10, n - 1), DATA[-10:])  # last, short block

    def test_cap_and_old_films(self):
        c = frames.RangeCache(cap=4 * frames.BLOCK)
        self.read(c, 0, len(DATA) - 1)
        self.assertLessEqual(c.used, 4 * frames.BLOCK)
        for i in range(3):  # a third film forgets the first one's blocks
            self.read(c, 0, 10, url=f"{self.url}?{i}")
        self.assertFalse(any(k[0] == self.url for k in c.blocks))


class FrameCmd(unittest.TestCase):
    def test_keyframe_only_small_jpeg(self):
        cmd = frames.frame_cmd("http://127.0.0.1:1/x", 12.34567, "ff")
        self.assertEqual(cmd[0], "ff")
        self.assertLess(cmd.index("-noaccurate_seek"), cmd.index("-i"))
        self.assertEqual(cmd[cmd.index("-ss") + 1], "12.346")
        self.assertEqual(cmd[cmd.index("-frames:v") + 1], "1")
        self.assertIn("scale=240:-2", cmd)
        self.assertEqual(frames.frame_cmd("x", -5)[frames.frame_cmd("x", -5).index("-ss") + 1], "0.000")


if __name__ == "__main__":
    unittest.main()
