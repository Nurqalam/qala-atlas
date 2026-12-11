#!/usr/bin/env python3
"""Fetch the pinned, public sources used by the Aktau 2026-11-18 dataset.

Uses one bounded Overpass request and bounded Overture Parquet queries. Existing
complete files are reused. Large source extracts stay outside the Git checkout.
This is a reproducible snapshot pipeline, not a background data refresh service.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

RELEASE = "2026-11-18.0"
BBOX = (51.0333475, 43.3560099, 51.4261645, 43.8869578)
USER_AGENT = "QALA-Atlas-geodata-research/0.3"
OVERPASS_QUERY = '''[out:json][timeout:90];(way[building](43.35,51.02,43.90,51.44);relation[building](43.35,51.02,43.90,51.44);way[highway](43.35,51.02,43.90,51.44);way[natural=coastline](43.35,51.02,43.90,51.44);way[natural=water](43.35,51.02,43.90,51.44);relation[natural=water](43.35,51.02,43.90,51.44);way[landuse~"forest|grass|recreation_ground"](43.35,51.02,43.90,51.44);way[leisure=park](43.35,51.02,43.90,51.44););out geom;'''


def now():
    return datetime.now(timezone.utc).isoformat()


def metadata(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))


def download_json(url, target, *, data=None):
    headers = {"User-Agent": USER_AGENT}
    if data:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    with urlopen(Request(url, data=data, headers=headers), timeout=110) as response:
        raw = response.read()
    parsed = json.loads(raw)
    if isinstance(parsed, dict) and parsed.get("remark"):
        raise RuntimeError("Source returned a partial/error result: " + parsed["remark"])
    temporary = target.with_suffix(target.suffix + ".part")
    temporary.write_bytes(raw)
    temporary.replace(target)
    return parsed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", type=Path, required=True)
    args = parser.parse_args()
    p = args.work_dir
    p.mkdir(parents=True, exist_ok=True)
    if not (p / "nominatim-aktau.json").exists():
        url = "https://nominatim.openstreetmap.org/search?q=Aktau%2C%20Kazakhstan&format=jsonv2&polygon_geojson=1"
        data = download_json(url, p / "nominatim-aktau.json")
        if not any(r.get("osm_id") == 5515125 for r in data):
            raise RuntimeError("Expected OSM administration 5515125 was not returned")
        metadata(p / "nominatim-provenance.json", {
            "url": url, "retrievedAt": now(), "licence": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors",
            "copyrightUrl": "https://www.openstreetmap.org/copyright"})
    if not (p / "aktau-overpass-raw.json").exists():
        url = "https://overpass.private.coffee/api/interpreter"
        (p / "aktau-query.overpassql").write_text(OVERPASS_QUERY)
        data = download_json(url, p / "aktau-overpass-raw.json",
                             data=urlencode({"data": OVERPASS_QUERY}).encode())
        metadata(p / "overpass-provenance.json", {
            "endpoint": url, "retrievedAt": now(), "query": OVERPASS_QUERY,
            "osmBase": data.get("osm3s"), "bytes": (p / "aktau-overpass-raw.json").stat().st_size})
    import duckdb
    connection = duckdb.connect()
    connection.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;")
    connection.execute("SET threads=4; SET memory_limit='1GB'; SET http_timeout=40; SET http_retries=0;")
    tables = [
        ("buildings", "building", "buildings", "id,height,min_height,num_floors,subtype,class,names,sources,has_parts,version"),
        ("buildings", "building_part", "building_part", "id,height,min_height,num_floors,min_floor,is_underground,names,sources,building_id,version"),
        ("transportation", "segment", "segment", "id,names,subtype,class,sources,version"),
        ("base", "water", "water", "id,names,subtype,class,sources,source_tags,version"),
        ("base", "land_use", "land_use", "id,names,subtype,class,sources,source_tags,version"),
    ]
    west, south, east, north = BBOX
    for theme, feature_type, output_type, columns in tables:
        target = p / f"aktau-overture-{output_type}-raw.json"
        if target.exists():
            print("Reusing", target.name, flush=True)
            continue
        url = f"s3://overturemaps-us-west-2/release/{RELEASE}/theme={theme}/type={feature_type}/*"
        geometry = (f"ST_AsGeoJSON(ST_Intersection(geometry, ST_MakeEnvelope({west},{south},{east},{north})))"
                    if feature_type in {"water", "land_use"} else "ST_AsGeoJSON(geometry)")
        query = (f"SELECT {columns}, {geometry} AS geometry FROM read_parquet('{url}', hive_partitioning=1) "
                 f"WHERE bbox.xmin<={east} AND bbox.xmax>={west} AND bbox.ymin<={north} AND bbox.ymax>={south}")
        if feature_type == "segment":
            query += " AND subtype='road'"
        query_name = "aktau-overture-query.sql" if feature_type == "building" else f"aktau-overture-{output_type}-query.sql"
        (p / query_name).write_text(query)
        print("Fetching bounded", theme, feature_type, flush=True)
        temporary = target.with_suffix(target.suffix + ".part")
        # File path is supplied through the SQL parameter interface, not string interpolation.
        result = connection.execute("COPY (" + query + ") TO ? (FORMAT JSON, ARRAY true)", [str(temporary)]).fetchall()
        temporary.replace(target)
        provenance_name = "overture-provenance.json" if feature_type == "building" else f"overture-{output_type}-provenance.json"
        metadata(p / provenance_name, {
            "url": url, "release": RELEASE, "fetchedAt": now(), "query": query,
            "rows": result, "license": "ODbL 1.0",
            "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/"})
        print("Saved", target.name, result, flush=True)


if __name__ == "__main__":
    main()
