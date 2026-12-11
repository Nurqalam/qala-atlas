#!/usr/bin/env python3
"""Extract named public places from the recorded OSM snapshot, without inventing services.

Usage: python scripts/extract-aktau-places.py --input /path/aktau-overpass-raw.json
The source snapshot is the one recorded by fetch-aktau-data.py. Point features
not present in that input cannot be reconstructed; this is not a complete POI list.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
from shapely.geometry import Point, Polygon, MultiPolygon, LineString


def category(tags):
    amenity = tags.get('amenity', '')
    if amenity in ['school', 'college', 'university', 'kindergarten']:
        return 'school'
    if amenity in ['hospital', 'clinic', 'doctors', 'pharmacy', 'dentist'] or tags.get('healthcare'):
        return 'health'
    if tags.get('shop'):
        return 'shop'
    if tags.get('leisure') in ['sports_centre', 'stadium', 'fitness_centre', 'swimming_pool']:
        return 'sport'
    if amenity in ['bus_station', 'ferry_terminal', 'fuel'] or tags.get('railway') == 'station':
        return 'transport'
    if tags.get('leisure') in ['park', 'garden', 'playground']:
        return 'park'
    if amenity in ['library', 'theatre', 'cinema', 'community_centre', 'arts_centre', 'townhall', 'place_of_worship'] or tags.get('tourism') in ['museum', 'attraction', 'artwork']:
        return 'culture'
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--city', default='public/data/aktau/city.json')
    parser.add_argument('--output', default='public/data/aktau/places.json')
    args = parser.parse_args()
    source_path = Path(args.input)
    raw = json.loads(source_path.read_text())
    city = json.loads(Path(args.city).read_text())
    origin = city['manifest']['origin']
    rad = math.pi / 180
    def project(lon, lat):
        return [(lon-origin[0])*rad*6378137*math.cos(origin[1]*rad), -(lat-origin[1])*rad*6378137]
    boundary = MultiPolygon([Polygon(p[0], p[1:]) for p in city['boundary']])
    geo_by_osm = {b['sourceUrl']: b['id'] for b in city['buildings']}
    places = []
    seen = set()
    for element in raw['elements']:
        tags = element.get('tags', {})
        group = category(tags)
        name = tags.get('name:ru') or tags.get('name') or tags.get('name:kk')
        if not group or not name or tags.get('access') == 'private' or tags.get('disused') == 'yes':
            continue
        geometry = element.get('geometry', [])
        coords = [(p['lon'], p['lat']) for p in geometry if 'lon' in p and 'lat' in p]
        if len(coords) >= 2:
            shape = Polygon(coords) if len(coords) >= 4 and coords[0] == coords[-1] else LineString(coords)
            if not shape.is_valid:
                shape = shape.buffer(0)
            if shape.is_empty:
                continue
            point = shape.representative_point()
        elif 'lat' in element and 'lon' in element:
            point = Point(element['lon'], element['lat'])
        elif 'center' in element:
            point = Point(element['center']['lon'], element['center']['lat'])
        else:
            continue
        position = project(point.x, point.y)
        if not boundary.covers(Point(position)):
            continue
        identity = f"osm:{element['type']}:{element['id']}"
        if identity in seen:
            continue
        seen.add(identity)
        url = f"https://www.openstreetmap.org/{element['type']}/{element['id']}"
        street = tags.get('addr:street') or tags.get('addr:place') or tags.get('addr:quarter') or ''
        address = ', '.join(v for v in [street, tags.get('addr:housenumber', '')] if v)
        item = {
            'id': identity, 'name': name, 'category': group, 'address': address,
            'coordinates': [round(point.x, 7), round(point.y, 7)],
            'position': [round(v, 1) for v in position], 'sourceIds': ['osm-places-snapshot'],
            'sourceUrl': url,
            'description': 'Название и расположение по OpenStreetMap. Работа организации и режим приёма отдельно не проверены.',
        }
        if url in geo_by_osm:
            item['featureId'] = geo_by_osm[url]
        places.append(item)
    places.sort(key=lambda p: (p['category'], p['name'], p['id']))
    result = {
        'schemaVersion': 1, 'checkedAt': '2026-11-26',
        'sourceTimestamp': raw['osm3s']['timestamp_osm_base'],
        'sourceTitle': 'OpenStreetMap · именованные объекты из сохранённого среза',
        'sourceUrl': 'https://www.openstreetmap.org/copyright',
        'sourceSha256': hashlib.sha256(source_path.read_bytes()).hexdigest(),
        'license': 'ODbL 1.0', 'licenseUrl': 'https://opendatacommons.org/licenses/odbl/1-0/',
        'note': 'Показаны только именованные публичные объекты с геометрией в исходной выборке OSM. Это неполный справочник. Дата базы — дата среза, не подтверждение работы организации. Адреса и часы работы не дополнялись догадками.',
        'places': places,
    }
    Path(args.output).write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
    from collections import Counter
    print(json.dumps({'places': len(places), 'categories': dict(Counter(p['category'] for p in places)), 'sourceTimestamp': result['sourceTimestamp']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
