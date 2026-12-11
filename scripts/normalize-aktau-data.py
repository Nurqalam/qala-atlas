#!/usr/bin/env python3
"""Build the QALA Atlas public Aktau dataset from saved, open source extracts.

The input directory holds the reproducible Overture/Nominatim/OSM extracts.
No private passport, ownership, account, meter, or utility network data is used.
Requires shapely 2.x. See docs/AKTAU_DATA.md for sources and interpretation.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections import Counter
from pathlib import Path

from shapely import make_valid, normalize
from shapely.geometry import GeometryCollection, MultiPolygon, Point, Polygon, box, shape
from shapely.ops import transform, unary_union

RELEASE = "2026-11-18.0"
ORIGIN = [51.17, 43.65]
BOUNDARY_ID = 5515125
GEO_BOUNDS = [51.0333475, 43.3560099, 51.4261645, 43.8869578]
DATASET_ID = "aktau-overture-2026-11-18-osm-boundary-v1"
METRES_LAT = math.pi * 6378137 / 180
METRES_LON = METRES_LAT * math.cos(math.radians(ORIGIN[1]))
ODBL_URL = "https://opendatacommons.org/licenses/odbl/1-0/"
SOURCE_TITLE = f"Overture Maps Buildings, release {RELEASE}"
SOURCE_URL = "https://docs.overturemaps.org/guides/buildings/"


def load(path: Path):
    return json.loads(path.read_text())


def write(path: Path, value, pretty=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False,
                                    indent=2 if pretty else None,
                                    separators=None if pretty else (",", ":")))
    temporary.replace(path)


def project(x, y, z=None):
    return ((x - ORIGIN[0]) * METRES_LON, (ORIGIN[1] - y) * METRES_LAT)


def point(x, y):
    a, b = project(x, y)
    return [round(a, 1), round(b, 1)]


def polygon_parts(g):
    if g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    if isinstance(g, (MultiPolygon, GeometryCollection)):
        return [p for child in g.geoms for p in polygon_parts(child)]
    return []


def clean_polygon(g):
    if not g.is_valid:
        g = make_valid(g)
    p = polygon_parts(g)
    if not p:
        return GeometryCollection()
    return p[0] if len(p) == 1 else MultiPolygon(p)


def geometry(record):
    raw = record["geometry"]
    return shape(json.loads(raw) if isinstance(raw, str) else raw)


def ring(coords):
    pts = []
    for xy in coords:
        p = point(xy[0], xy[1])
        if not pts or pts[-1] != p:
            pts.append(p)
    if pts and pts[0] != pts[-1]:
        pts.append(pts[0])
    return pts if len(pts) >= 4 else []


def polygons(g):
    result = []
    for p in polygon_parts(g):
        outer = ring(p.exterior.coords)
        if not outer:
            continue
        holes = [r for interior in p.interiors if (r := ring(interior.coords))]
        result.append([outer, *holes])
    return result


def paths(g):
    if g.is_empty:
        return []
    if g.geom_type == "LineString":
        coords = []
        for xy in g.coords:
            p = point(xy[0], xy[1])
            if not coords or coords[-1] != p:
                coords.append(p)
        return [coords] if len(coords) >= 2 else []
    if hasattr(g, "geoms"):
        return [p for child in g.geoms for p in paths(child)]
    return []


def name(record):
    names = record.get("names") or {}
    common = names.get("common") or {}
    return common.get("ru") or names.get("primary") or common.get("kk") or None


def primary_source(record):
    sources = record.get("sources") or []
    return (next((s for s in sources if s.get("property") == "/geometry"), None)
            or next((s for s in sources if s.get("property") in ("", None)), None)
            or (sources[0] if sources else {}))


def osm_reference(source):
    match = re.fullmatch(r"([nwr])(\d+)(?:@\d+)?", source.get("record_id") or "")
    if not match:
        return None
    return ({"n": "node", "w": "way", "r": "relation"}[match[1]], int(match[2]))


def address(tags):
    if tags.get("addr:full"):
        return tags["addr:full"]
    pieces = []
    for key in ["addr:quarter", "addr:place", "addr:street:ru", "addr:street"]:
        value = tags.get(key)
        if value and value not in pieces:
            pieces.append(value)
    house = tags.get("addr:housenumber")
    if house:
        pieces.append(house)
    return ", ".join(pieces) or None


def positive(value):
    return isinstance(value, (int, float)) and math.isfinite(value) and value > 0


def hash_shard(feature_id):
    value = 2166136261
    for byte in feature_id.encode("utf-8"):
        value = ((value ^ byte) * 16777619) & 0xFFFFFFFF
    return f"{value % 64:02x}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()
    source_dir, out_dir = args.source_dir, args.out_dir
    nominatim = load(source_dir / "nominatim-aktau.json")
    boundary_record = next(r for r in nominatim if r["osm_id"] == BOUNDARY_ID)
    boundary = clean_polygon(shape(boundary_record["geojson"]))
    coverage = box(*GEO_BOUNDS)
    old_osm = load(source_dir / "aktau-overpass-raw.json")
    osm_tags = {(r["type"], r["id"]): r.get("tags", {}) for r in old_osm["elements"]}
    old_osm_date = old_osm["osm3s"]["timestamp_osm_base"]
    audit = Counter()
    providers = Counter()
    source_versions = Counter()
    buildings = []
    all_buildings = load(source_dir / "aktau-overture-buildings-raw.json")
    for row in all_buildings:
        g = geometry(row)
        if not g.is_valid:
            audit["buildingGeometryRepaired"] += 1
        g = clean_polygon(g)
        if g.is_empty:
            audit["emptyBuildingGeometry"] += 1
            continue
        if not boundary.covers(g.representative_point()):
            audit["buildingsOutsideBoundary"] += 1
            continue
        if not boundary.covers(g):
            audit["acceptedBuildingsCrossingBoundary"] += 1
        poly = polygons(g)
        if not poly:
            audit["buildingsCollapsedAfterRounding"] += 1
            continue
        source = primary_source(row)
        providers[source.get("dataset") or "Unknown"] += 1
        source_versions[(source.get("dataset"), source.get("version"))] += 1
        reference = osm_reference(source)
        tags = osm_tags.get(reference, {}) if reference else {}
        url = (f"https://www.openstreetmap.org/{reference[0]}/{reference[1]}"
               if reference else SOURCE_URL)
        kind = row.get("class") or row.get("subtype") or "unknown"
        floors = row.get("num_floors") if positive(row.get("num_floors")) else None
        min_height = row.get("min_height") or 0
        if not isinstance(min_height, (int, float)) or not math.isfinite(min_height) or min_height < 0:
            min_height = 0
        # Overture height is lowest-to-highest span. The renderer height is top elevation.
        if positive(row.get("height")):
            height, height_source = row["height"] + min_height, "height"
        elif floors:
            height, height_source = floors * 3, "levels"
        else:
            height = 3 if kind in {"garage", "garages", "shed", "carport"} else 9
            height_source = "assumed"
        if height <= min_height:
            min_height = 0
            audit["invalidMinimumHeightReset"] += 1
        # Derive selection centers from the final rounded geometry, not a subtly
        # different source polygon. Keep extra precision only if rounding would
        # put a point outside a narrow or concave footprint.
        rounded_local = MultiPolygon([Polygon(rings[0], rings[1:]) for rings in poly])
        center = rounded_local.representative_point()
        center_local = [round(center.x, 1), round(center.y, 1)]
        if not rounded_local.covers(Point(*center_local)):
            center_local = [center.x, center.y]
            audit["centersRetainedWithExtraPrecision"] += 1
        coordinates = [round(ORIGIN[0] + center_local[0] / METRES_LON, 7),
                       round(ORIGIN[1] - center_local[1] / METRES_LAT, 7)]
        local = transform(project, g)
        building = {
            "id": "overture:" + row["id"], "name": name(row), "address": address(tags),
            "kind": kind, "polygons": poly, "center": center_local,
            "coordinates": coordinates,
            "bounds": [round(v, 1) for v in local.bounds],
            "height": round(height, 2), "minHeight": round(min_height, 2),
            "heightSource": height_source, "levels": floors,
            "area": round(local.area, 1), "sourceUrl": url,
            "sourceUpdatedAt": source.get("update_time") or None,
        }
        buildings.append(building)
        if building["address"]:
            audit["buildingsWithAddressFromOsmSnapshot"] += 1
        if building["name"]:
            audit["buildingsWithName"] += 1
        if row.get("has_parts"):
            audit["buildingsWithPartsSimplifiedToEnvelope"] += 1
        if any(len(p) > 1 for p in poly):
            audit["buildingsWithCourtyardHoles"] += 1
    buildings.sort(key=lambda r: r["id"])

    roads = []
    road_rows = load(source_dir / "aktau-overture-segment-raw.json")
    for row in road_rows:
        g = geometry(row).intersection(boundary)
        line_paths = paths(g)
        if line_paths:
            roads.append({"id": "overture:" + row["id"], "name": name(row),
                          "kind": row.get("class") or "unknown", "paths": line_paths})
    roads.sort(key=lambda r: r["id"])

    labels = []
    city = next((r for r in nominatim if r.get("osm_id") == 2512086), None)
    if city:
        labels.append({"id": "osm:relation:2512086", "name": "Ақтау / Актау", "kind": "city",
                       "position": point(float(city["lon"]), float(city["lat"]))})
    areas = []
    water_union = GeometryCollection()
    water_rows = load(source_dir / "aktau-overture-water-raw.json")
    # Named lake polygons take precedence over overlapping generic ocean polygons.
    water_rows.sort(key=lambda r: (r.get("subtype") == "ocean", not bool(name(r)), r["id"]))
    for row in water_rows:
        if row.get("subtype") == "physical":
            continue
        g = clean_polygon(geometry(row).intersection(coverage))
        if g.is_empty:
            continue
        if not water_union.is_empty:
            before = g.area
            g = clean_polygon(g.difference(water_union))
            if g.is_empty or g.area < before * 0.000001:
                audit["overlappingWaterAreasRemoved"] += 1
                continue
        poly = polygons(g)
        if not poly:
            continue
        water_union = unary_union([water_union, g])
        areas.append({"id": "overture:" + row["id"], "name": name(row), "kind": "water", "polygons": poly})
        if name(row) and transform(project, g).area > 30000:
            p = g.representative_point()
            labels.append({"id": "water-label:" + row["id"], "name": name(row),
                           "kind": "water", "position": point(p.x, p.y)})
    green = {"park", "grass", "garden", "forest", "recreation_ground", "wood"}
    land_rows = load(source_dir / "aktau-overture-land_use-raw.json")
    for row in land_rows:
        source_g = clean_polygon(geometry(row))
        g = clean_polygon(source_g.intersection(boundary))
        if g.is_empty:
            continue
        poly = polygons(g)
        if not poly:
            continue
        cl, subtype = row.get("class"), row.get("subtype")
        kind = ("green" if cl in green or subtype == "park" else "industrial" if cl == "industrial"
                else "residential" if subtype == "residential" else "other")
        areas.append({"id": "overture:" + row["id"], "name": name(row), "kind": kind, "polygons": poly})
        place = (row.get("source_tags") or {}).get("place")
        if name(row) and (place or kind == "green") and boundary.covers(source_g.representative_point()):
            p = g.representative_point()
            labels.append({"id": "area-label:" + row["id"], "name": name(row),
                           "kind": place or "park", "position": point(p.x, p.y)})
    # Area order retains water first. Renderer puts land-use fills above the base ground.
    labels.sort(key=lambda r: (r["kind"] != "city", r["id"]))

    height_counts = Counter(b["heightSource"] for b in buildings)
    buildings_provenance = load(source_dir / "overture-provenance.json")
    boundary_provenance = load(source_dir / "nominatim-provenance.json")
    limitations = [
        "Это геометрическая модель уровня LOD1 из открытой картографии, а не полная фотограмметрия, кадастр или проверенная исполнительная модель города.",
        "18.11.2026 — дата релиза Overture, а не дата съёмки. В источниках зданий указаны версии OSM 01.11.2026 и Microsoft ML 11.08.2026; дата снимка конкретного контура обычно отсутствует.",
        "Контуры ML могут содержать пропуски и ошибки. Наличие объекта на карте не подтверждает его ввод в эксплуатацию, назначение, право собственности или техническое состояние.",
        "Граница — картографическое административное отношение OpenStreetMap 5515125, полученное через Nominatim. Она не заменяет официальную границу или кадастровую выписку.",
        f"Здания включены по внутренней точке контура. {audit['acceptedBuildingsCrossingBoundary']} контуров пересекают границу и сохранены целиком; дороги и наземные зоны обрезаны ею. Водная заливка Каспия показана в пределах покрытия карты.",
        "Высота из источника не означает геодезическую проверку. Этажность переведена в объём по 3 м/этаж; неизвестные высоты условно 9 м, гаражи/сараи — 3 м. Все три статуса различаются в данных.",
        f"{audit['buildingsWithPartsSimplifiedToEnvelope']} зданий с несколькими частями показаны единым контуром без подробной формы крыши. Их части не прибавлены к количеству зданий.",
        f"Адреса дополнены только по совпадающему ID OSM из среза {old_osm_date[:10]}; у других объектов адрес неизвестен. sourceUpdatedAt — редакция записи источника, а не дата съёмки или постройки.",
        "Модель плоская: рельеф, текстуры фасадов, инженерные сети, принадлежность, лицевые счета, тарифы и документы не получены из картографии и не заполнены вымышленными значениями.",
    ]
    manifest = {
        "datasetId": DATASET_ID, "title": "Актау · открытая геометрическая модель города",
        "fetchedAt": buildings_provenance["fetchedAt"], "dataTimestamp": "2026-11-18",
        "buildingsRelease": RELEASE,
        "layerDates": {
            "buildings": "Overture release 2026-11-18.0; source OSM 2026-11-01; Microsoft ML 2026-08-11",
            "roads": "Overture release 2026-11-18.0; source OSM 2026-11-07; TomTom Orbis version 2645",
            "areas": "Overture release 2026-11-18.0; source OSM 2026-11-01",
            "boundary": "Nominatim retrieval " + boundary_provenance["retrievedAt"],
            "addresses": "OpenStreetMap database " + old_osm_date,
        },
        "origin": ORIGIN, "geoBounds": GEO_BOUNDS,
        "scope": "Территория Ақтау қалалық әкімдігі по OpenStreetMap relation 5515125. Здания отобраны по внутренней точке контура; водная заливка включает Каспий в пределах прямоугольного покрытия.",
        "sources": [
            {"title": f"Overture Maps · buildings, transportation, base · {RELEASE}",
             "url": "https://docs.overturemaps.org/", "license": "ODbL 1.0", "licenseUrl": ODBL_URL},
            {"title": "© OpenStreetMap contributors · граница и адреса",
             "url": "https://www.openstreetmap.org/relation/5515125", "license": "ODbL 1.0",
             "licenseUrl": "https://www.openstreetmap.org/copyright"},
            {"title": "Microsoft ML Building Footprints · через Overture",
             "url": "https://docs.overturemaps.org/attribution/#buildings", "license": "ODbL 1.0 в релизе Overture",
             "licenseUrl": ODBL_URL},
            {"title": "TomTom Orbis · дороги через Overture",
             "url": "https://docs.overturemaps.org/attribution/#transportation", "license": "ODbL 1.0 в релизе Overture",
             "licenseUrl": ODBL_URL},
        ],
        "statistics": {"buildings": len(buildings), "roads": len(roads), "areas": len(areas),
                       "height": height_counts["height"], "levels": height_counts["levels"],
                       "assumed": height_counts["assumed"]},
        "heightRule": "height: высота из источника; levels: этажность × 3 м; assumed: 9 м, для гаражей и сараев 3 м. Условную высоту можно отключить. Все объёмы без рельефа и текстур.",
        "limitations": limitations,
    }
    local_boundary = transform(project, boundary)
    # Initial camera frames the main urban area; the full administrative extent remains navigable.
    initial = transform(project, box(51.115, 43.605, 51.235, 43.735))
    dataset = {"schemaVersion": 1, "manifest": manifest,
               "bounds": [round(v, 1) for v in local_boundary.bounds],
               "initialBounds": [round(v, 1) for v in initial.bounds],
               "boundary": polygons(boundary), "buildings": buildings, "roads": roads,
               "areas": areas, "labels": labels}
    write(out_dir / "city.json", dataset)
    write(out_dir / "manifest.json", manifest, pretty=True)
    fields = ["id", "name", "address", "kind", "coordinates", "area", "height", "heightSource",
              "levels", "sourceUrl", "sourceUpdatedAt"]
    catalog_meta = {"datasetId": DATASET_ID, "sourceTitle": SOURCE_TITLE, "sourceUrl": SOURCE_URL,
                    "dataTimestamp": "2026-11-18"}
    catalog = [{k: b[k] for k in fields} for b in buildings]
    write(out_dir / "passport-catalog.json", {**catalog_meta, "buildings": catalog})
    shards = {f"{i:02x}": [] for i in range(64)}
    for building in catalog:
        shards[hash_shard(building["id"])].append(building)
    for shard, values in shards.items():
        write(out_dir / "passport-catalog" / f"{shard}.json", {**catalog_meta, "buildings": values})
    inputs = []
    for filename in ["nominatim-aktau.json", "aktau-overpass-raw.json", "aktau-overture-buildings-raw.json",
                     "aktau-overture-building_part-raw.json", "aktau-overture-segment-raw.json",
                     "aktau-overture-water-raw.json", "aktau-overture-land_use-raw.json"]:
        file = source_dir / filename
        inputs.append({"filename": filename, "bytes": file.stat().st_size,
                       "sha256": hashlib.sha256(file.read_bytes()).hexdigest()})
    road_ids = {r["id"].removeprefix("overture:") for r in roads}
    area_ids = {r["id"].removeprefix("overture:") for r in areas}
    layer_providers = {}
    for layer, rows, selected_ids in [("roads", road_rows, road_ids), ("water", water_rows, area_ids), ("landUse", land_rows, area_ids)]:
        included = [r for r in rows if r["id"] in selected_ids]
        feature_counts = Counter(s for r in included for s in {s.get("dataset") for s in r.get("sources") or []})
        versions = Counter((s.get("dataset"), s.get("version")) for r in included for s in r.get("sources") or [])
        layer_providers[layer] = {
            "features": len(included), "featuresByProvider": dict(feature_counts),
            "sourceVersions": [{"provider": k[0], "version": k[1], "sourceRecords": v} for k, v in sorted(versions.items())],
        }
    provenance = {
        "datasetId": DATASET_ID, "license": "ODbL-1.0", "licenseUrl": ODBL_URL,
        "attribution": "© OpenStreetMap contributors; Overture Maps Foundation; Microsoft ML Building Footprints; TomTom",
        "release": RELEASE, "rawInputs": inputs,
        "queries": {p.name: p.read_text() for p in sorted(source_dir.glob("*.sql"))},
        "downloads": [load(p) for p in sorted(source_dir.glob("*provenance.json"))],
        "providersWithinBoundary": dict(providers),
        "layerProviders": layer_providers,
        "buildingSourceVersions": [{"provider": k[0], "version": k[1], "count": v} for k, v in sorted(source_versions.items())],
        "processing": {
            "projection": "Local equirectangular, R=6378137 m, origin [51.17,43.65], x east, z south; geometry rounded to 0.1 m. Approximate display/area projection, not a cadastral measurement.",
            "selection": "Polygon representative point covered by OSM administration 5515125; preserve full selected building footprint; clip roads/land use to administration, water to coverage rectangle.",
            "parts": "15 parents with has_parts rendered as single LOD1 volumes; separate building_part extract preserved outside public assets, not counted as independent buildings.",
            "height": manifest["heightRule"],
            "catalogShards": "FNV-1a 32-bit over UTF-8 ID, modulo 64, lower-case 2-digit hex filename.",
        },
        "audit": dict(audit), "statistics": manifest["statistics"], "labels": len(labels),
    }
    write(out_dir / "provenance.json", provenance, pretty=True)
    assert len({b["id"] for b in buildings}) == len(buildings)
    assert sum(height_counts.values()) == len(buildings)
    assert all(p.stat().st_size < 25 * 1024 * 1024 for p in out_dir.rglob("*.json"))
    print(json.dumps({"statistics": manifest["statistics"], "audit": dict(audit),
                      "providers": dict(providers), "labels": len(labels),
                      "files": {p.name: p.stat().st_size for p in out_dir.glob("*.json")},
                      "maxShardBytes": max(p.stat().st_size for p in (out_dir / "passport-catalog").glob("*.json"))},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
