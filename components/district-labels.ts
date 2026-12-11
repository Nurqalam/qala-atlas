type Point = { id: string; x: number; y: number; label: boolean };
type Marker = { name: string; category: string; geometryTarget?: boolean };
/** Keep each synthetic marker at its geographic position. Shorten the visible caption only. */
export function fitDistrictLabels(points: Point[], byId: Map<string,Marker>, width: number, height: number) {
  const detailed = points.some(p=>byId.get(p.id)?.geometryTarget);
  // At city scale, reserve the full clickable caption, not just its round pin.
  // Recompute on each projection so neighbours return as soon as there is room.
  const district = !detailed && points.find(p => byId.get(p.id)?.category === 'training' && p.label);
  const visible = district ? points.filter(p => {
    if (p.id === district.id) return true;
    const dx = p.x - district.x;
    const dy = Math.abs(p.y - district.y);
    const markerRadius = 20;
    const captionRight = 140;
    const captionHeight = 34;
    return dy >= captionHeight / 2 + markerRadius ||
      dx >= captionRight + markerRadius || dx <= -16 - markerRadius;
  }) : points;
  return visible.map(p=>{
    const item=byId.get(p.id);
    if (!item?.geometryTarget) return {...p, hide: detailed && item?.category==='training'};
    const title=item.name.replace(/\s*·\s*учебн(?:ый|ая|ое)\s*$/iu,'').replace(/^Технический узел /u,'Техузел ');
    const code=title.match(/Т-[А-ЯЁ]?\d+$/u)?.[0] || title;
    // Reserve the row up to the next marker, the zoom controls or the edge of the map.
    let edge = width - (p.y > height-255 ? 76 : 8);
    for(const q of points) {
      if(q.x>p.x && Math.abs(q.y-p.y)<46) edge=Math.min(edge,q.x-28);
    }
    const room=Math.floor(edge-p.x-(item.category==='house'?16:10));
    const full=room>=title.length*7.8+25;
    const caption=full?title:code;
    const label=room>=code.length*8+23;
    return {...p, label, caption, capWidth:Math.max(0,room), hide:false};
  }).filter(p=>!p.hide);
}
