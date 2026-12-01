#!/usr/bin/env python3
"""The address ranges the API refuses with 451 (api/data/geo-blocked.txt,
api/src/geo.rs): the countries and regions US sanctions cover comprehensively,
from DB-IP's free "lite" databases (CC BY 4.0, https://db-ip.com).

Countries come from the country database: Cuba (CU), Iran (IR) and North Korea
(KP). The occupied regions of Ukraine come from the city database's region
column, labelled under UA or RU: Crimea (UA-43), Sevastopol (UA-40), Donetsk
(UA-14) and Luhansk (UA-09). A region is the whole oblast as the database
names it, so some of Donetsk's and Luhansk's unoccupied parts are refused too.

Refresh once a month (DB-IP publishes on the 1st), then commit and deploy:

    M=$(date -u +%Y-%m)
    curl -sSfO https://download.db-ip.com/free/dbip-country-lite-$M.csv.gz
    curl -sSfO https://download.db-ip.com/free/dbip-city-lite-$M.csv.gz
    python3 scripts/geo-blocked.py dbip-country-lite-$M.csv.gz dbip-city-lite-$M.csv.gz \\
        > api/data/geo-blocked.txt

It stops, writing nothing, if any country or region matches no range: DB-IP
renaming a region would otherwise drop it silently.
"""

import csv
import gzip
import ipaddress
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
    print("# The address ranges seedelf-data-api refuses with 451 (api/src/geo.rs): the countries")
    print("# and regions US sanctions cover comprehensively. Made by scripts/geo-blocked.py.")
    print(f"# IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0: country lite {country_month},")
    print(f"# city lite {city_month}.")
    print(f"# version {min(country_month, city_month)}")
    for start, end, code in ranges:
        print(f"{start} {end} {code}")
    print(f"{len(ranges)} ranges, {len(codes)} codes", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
