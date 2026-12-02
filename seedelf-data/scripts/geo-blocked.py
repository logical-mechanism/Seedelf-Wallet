#!/usr/bin/env python3
"""The address ranges the API refuses with 451 (api/data/geo-blocked.txt,
api/src/geo.rs): the countries and regions US sanctions cover comprehensively,
from DB-IP's free "lite" databases (CC BY 4.0, https://db-ip.com).

Countries come from the country database: Cuba (CU), Iran (IR) and North Korea
(KP). The occupied regions of Ukraine come from the city database's region
column, labelled under UA or RU: Crimea (UA-43), Sevastopol (UA-40), Donetsk
(UA-14) and Luhansk (UA-09). A region is the whole oblast as the database
names it, so some of Donetsk's and Luhansk's unoccupied parts are refused too.

Refresh once a month (DB-IP publishes on the 1st), then commit and deploy.
deploy/README.md's block ("The monthly list of places") is the one to run: it
writes to a temporary file and moves it into place only when this script
succeeds. Never redirect straight into api/data/geo-blocked.txt: the shell
empties that file before the script runs, so a failure leaves it empty.

It stops, printing no list, if any country or region matches no range (DB-IP
renaming a region would otherwise drop it silently), or if any of them covers
less than half the IPv4 addresses it does in the list beside it,
api/data/geo-blocked.txt (a respelt name that leaves a place a fraction of
itself would otherwise pass). Its last lines, on stderr, say how many ranges
and IPv4 addresses each place has, against the list beside it. A real halving
is passed with GEO_ALLOW_SHRINK=1, once it's been read.
"""

import csv
import gzip
import ipaddress
import os
import pathlib
import re
import sys

COUNTRIES = {"CU", "IR", "KP"}

# The city database's region names (its `stateprov` column), as DB-IP spells
# them, under UA or RU. Variants are kept so a respelling still matches.
REGIONS = {
    "UA-43": {"Crimea", "Republic of Crimea", "Autonomous Republic of Crimea"},
    "UA-40": {"Sebastopol City", "Sevastopol", "Sevastopol City"},
    "UA-14": {"Donetsk", "Donetsk Oblast"},
    "UA-09": {"Luhansk", "Luhansk Oblast", "Lugansk"},
}
REGION_COUNTRIES = {"UA", "RU"}

MONTH = re.compile(r"dbip-(country|city)-lite-(\d{4}-\d{2})\.csv\.gz$")


def rows(path: str):
    with gzip.open(path, "rt", encoding="utf-8", newline="") as file:
        yield from csv.reader(file)


def month_of(path: str, kind: str) -> str:
    found = MONTH.search(pathlib.Path(path).name)
    if not found or found.group(1) != kind:
        sys.exit(f"{path}: expected dbip-{kind}-lite-YYYY-MM.csv.gz")
    return found.group(2)


def merged(ranges):
    """Sorted, with neighbours of the same code joined into one range."""
    out = []
    for start, end, code in sorted(ranges, key=lambda r: (r[0].version, int(r[0]))):
        if out:
            last_start, last_end, last_code = out[-1]
            if last_code == code and last_end.version == start.version and int(last_end) + 1 >= int(start):
                out[-1] = (last_start, max(last_end, end, key=int), code)
                continue
            if last_end.version == start.version and int(last_end) >= int(start):
                sys.exit(f"overlapping ranges: {last_start}-{last_end} {last_code} and {start}-{end} {code}")
        out.append((start, end, code))
    return out


def cover(ranges) -> dict:
    """Each code's ranges and the IPv4 addresses they cover: {code: (ranges, addresses)}."""
    out = {}
    for start, end, code in ranges:
        count, addresses = out.get(code, (0, 0))
        if start.version == 4:
            addresses += int(end) - int(start) + 1
        out[code] = (count + 1, addresses)
    return out


def committed(path: pathlib.Path) -> list:
    """The ranges of the list at `path`, as (start, end, code); none when there's no such file."""
    if not path.is_file():
        return []
    ranges = []
    for line in path.read_text(encoding="utf-8").splitlines():
        fields = line.split()
        if len(fields) == 3 and not line.startswith("#"):
            ranges.append((ipaddress.ip_address(fields[0]), ipaddress.ip_address(fields[1]), fields[2]))
    return ranges


def halved(new: dict, old: dict) -> list:
    """The codes covering less than half the IPv4 addresses they did, as words."""
    return [
        f"{code}: {new.get(code, (0, 0))[1]} IPv4 addresses, {addresses} before"
        for code, (_, addresses) in sorted(old.items())
        if new.get(code, (0, 0))[1] * 2 < addresses
    ]


def main(country_path: str, city_path: str) -> None:
    country_month = month_of(country_path, "country")
    city_month = month_of(city_path, "city")
    found = []
    for row in rows(country_path):
        if row[2] in COUNTRIES:
            found.append((ipaddress.ip_address(row[0]), ipaddress.ip_address(row[1]), row[2]))
    for row in rows(city_path):
        if row[3] not in REGION_COUNTRIES:
            continue
        for code, names in REGIONS.items():
            if row[4] in names:
                found.append((ipaddress.ip_address(row[0]), ipaddress.ip_address(row[1]), code))
    codes = {code for _, _, code in found}
    missing = sorted((COUNTRIES | set(REGIONS)) - codes)
    if missing:
        sys.exit(f"no range for {', '.join(missing)}: check DB-IP's names")
    ranges = merged(found)
    now = cover(ranges)
    before = cover(committed(pathlib.Path(__file__).resolve().parent.parent / "api/data/geo-blocked.txt"))
    for code in sorted(now):
        was = f", {before[code][0]} and {before[code][1]} before" if code in before else ""
        print(f"{code}: {now[code][0]} ranges, {now[code][1]} IPv4 addresses{was}", file=sys.stderr)
    shrunk = halved(now, before)
    if shrunk and os.environ.get("GEO_ALLOW_SHRINK") != "1":
        sys.exit(
            "less than half of what the list beside this script covers, so nothing is written:\n  "
            + "\n  ".join(shrunk)
            + "\nCheck DB-IP's names (REGIONS); if the drop is real, run again with GEO_ALLOW_SHRINK=1"
        )
    print("# The address ranges seedelf-data-api refuses with 451 (api/src/geo.rs): the countries")
    print("# and regions US sanctions cover comprehensively. Made by scripts/geo-blocked.py.")
    print("# IP Geolocation by DB-IP (https://db-ip.com), licensed CC BY 4.0")
    print(f"# (https://creativecommons.org/licenses/by/4.0/): country lite {country_month}, city lite")
    print(f"# {city_month}, cut down to these places, with neighbouring ranges joined.")
    print(f"# version {min(country_month, city_month)}")
    for start, end, code in ranges:
        print(f"{start} {end} {code}")
    print(f"{len(ranges)} ranges, {len(codes)} codes", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
