"""Offline tests for ratings.py (no network). Run: python3 -m unittest discover -s tests"""

import gzip
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import genres  # noqa: E402
import ratings  # noqa: E402

CSV = (
    "l,imdb,rt\r\n"
    "Interstellar,tt0816692,73%\r\n"
    "Interstellar,tt0816692,7.1/10\r\n"
    "Interstellar,tt0816692,72%\r\n"
    "Heat,tt0113277,\r\n"
    "Some Film,tt1234567,6.2/10\r\n"
    "No Id,,50%\r\n"
    "Bad Id,nm0000001,50%\r\n"
)


class WikidataCsv(unittest.TestCase):
    def test_keeps_only_percent_and_max(self):
        rows = ratings.parse_wd_csv(CSV, 2014)
        self.assertEqual(rows, [
            ["heat", 2014, "tt0113277", None],
            ["interstellar", 2014, "tt0816692", 73],
            ["some film", 2014, "tt1234567", None],
        ])


class Matching(unittest.TestCase):
    rows = [
        ["heat", 1995, "tt0113277", 83],
        ["heat", 1986, "tt0091183", None],
        ["the dark knight", 2007, "tt9999999", None],  # festival-year duplicate of another film
        ["the dark knight", 2008, "tt0468569", 94],
        ["jailer", 2022, "tt1", None],
        ["jailer", 2023, "tt11663228", None],
    ]
    imdb = {"tt0113277": [83, 700000], "tt0468569": [90, 3000000], "tt1": [50, 10]}

    def test_exact_year_wins_and_key_format(self):
        lib = [{"t": "The Dark Knight", "y": 2008}, {"t": "Heat", "y": 1996}, {"t": "Jailer", "y": 2023},
               {"t": "Untitled", "y": None}, {"t": "Heat", "y": 2010}]
        out = ratings.match(self.rows, self.imdb, lib)
        self.assertEqual(out[genres.norm("The Dark Knight") + "|" + "2008"], [90, 3000000, 94, "tt0468569"])
        self.assertEqual(out["heat|1996"], [83, 700000, 83, "tt0113277"])  # +/- 1 year
        self.assertEqual(out["jailer|2023"], [0, 0, None, "tt11663228"])  # exact year beats more votes
        self.assertNotIn("heat|2010", out)
        self.assertFalse(any(k.endswith("|") for k in out))  # no-year titles are skipped
        self.assertEqual(len(out), 3)

    def test_key_uses_genres_norm(self):
        out = ratings.match([["amelie", 2001, "tt0211915", 89]], {}, [{"t": "Amélie", "y": 2001}])
        self.assertEqual(list(out), [genres.norm("Amélie") + "|2001"])


class ImdbTsv(unittest.TestCase):
    def test_streamed_gzip(self):
        tsv = ("tconst\taverageRating\tnumVotes\n"
               "tt0816692\t8.7\t2300000\n"
               "tt0113277\t8.3\t750000\n"
               "tt0000001\t5.7\t2100\n").encode()
        gz = gzip.GzipFile(fileobj=io.BytesIO(gzip.compress(tsv)))
        out = ratings.parse_imdb_tsv(gz, {"tt0816692", "tt0113277"})
        self.assertEqual(out, {"tt0816692": [87, 2300000], "tt0113277": [83, 750000]})


if __name__ == "__main__":
    unittest.main()
