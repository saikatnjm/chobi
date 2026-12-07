import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402


class MyListTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = server.MYLIST_FILE
        server.MYLIST_FILE = Path(self.tmp.name) / "cache" / "mylist.json"

    def tearDown(self):
        server.MYLIST_FILE = self.old
        self.tmp.cleanup()

    def test_add_moves_to_top_and_delete(self):
        server.add_mylist_item({"id": "key:heat|1995", "kind": "movie", "key": "heat|1995", "title": "Heat", "y": 1995,
                                "poster": {"host": "7", "href": "/a/"}, "junk": "x"})
        server.add_mylist_item({"id": "f:12|/TV/Dark/", "kind": "folder", "host": "12", "href": "/TV/Dark/", "title": "Dark"})
        server.add_mylist_item({"id": "key:heat|1995", "kind": "movie", "key": "heat|1995", "title": "Heat"})
        items = server.read_mylist()
        self.assertEqual([i["id"] for i in items], ["key:heat|1995", "f:12|/TV/Dark/"])
        self.assertNotIn("junk", items[0])
        server.delete_mylist_item("f:12|/TV/Dark/")
        self.assertEqual(len(server.read_mylist()), 1)

    def test_rejects_bad_items(self):
        for bad in ([1], {"id": "", "kind": "movie"}, {"id": "x", "kind": "song"}):
            with self.assertRaises(ValueError):
                server.add_mylist_item(bad)


if __name__ == "__main__":
    unittest.main()
