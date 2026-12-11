import type { AktauBuilding, AktauDataset, AktauLabel } from './aktau-types.ts';

export function normalizeAktauSearch(value: string): string {
  return value.toLocaleLowerCase('ru').replace(/№/gu, ' ').normalize('NFKC').replace(/ё/g, 'е')
    .replace(/(\d+)[- ](?:й|ый|ий)(?=\s|$)/gu, '$1')
    .replace(/микрорайон[а-я]*|мкр[н.]*/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(?:^|\s)(?:дом|д)(?=\s*\d)/gu, ' ')
    // Match common spellings of the complex on the existing address index.
    .replace(/(?:^|\s)(?:жк\s*)?(?:грин|глим|green)\s*(?:плаза|plaza)(?=\s|$)/gu, ' green plaza')
    .trim().replace(/\s+/g, ' ');
}

export function aktauBuildingTitle(building: AktauBuilding): string {
  const name = building.name?.trim(), address = building.address?.trim();
  const numericName = !!name && /^\d+(?:\s*[/.-]\s*\d+)*$/u.test(name);
  return (numericName ? address || name : name || address) || 'Здание без названия';
}

export type AktauSearchResult =
  | { type: 'building'; item: AktauBuilding; search: string; identifiers?: string }
  | { type: 'place'; item: AktauLabel; search: string; identifiers?: string };

export function createAktauSearchIndex(dataset: AktauDataset): AktauSearchResult[] {
  return [
    ...dataset.labels.map(item => ({ type: 'place' as const, item, search: normalizeAktauSearch(item.name) })),
    ...dataset.buildings.map(item => ({ type: 'building' as const, item,
      search: normalizeAktauSearch([item.name, item.address].filter(Boolean).join(' ')),
      identifiers: normalizeAktauSearch(item.id + ' ' + item.sourceUrl) })),
  ];
}

export function searchAktau(index: AktauSearchResult[], query: string, limit = 24): AktauSearchResult[] {
  const normalized = normalizeAktauSearch(query);
  const words = normalized.split(' ').filter(Boolean);
  if (!words.length) return index.filter(result => result.type === 'place').slice(0, limit);
  const numericWords = [...new Set(words.filter(word => /^\d+$/u.test(word)))];
  function numericBonus(result: AktauSearchResult): number {
    if (!numericWords.length) return 0;
    const numbers = new Set(result.search.split(' ').filter(word => /^\d+$/u.test(word)));
    const matches = numericWords.filter(word => numbers.has(word)).length;
    const address = result.type === 'building' && result.item.address ? normalizeAktauSearch(result.item.address) : result.search;
    const addressNumbers = address.split(' ').filter(word => /^\d+$/u.test(word));
    let position = -1;
    const ordered = numericWords.length > 1 && numericWords.every(word => {
      position = addressNumbers.indexOf(word, position + 1);
      return position !== -1;
    });
    // Preserve match tiers while preferring whole numbers in district/house order.
    return .25 * matches / Math.max(numericWords.length, numbers.size) + (ordered ? .1 : 0);
  }
  return index.map(result => ({ result, score: result.search === normalized ? 0
    : words.every(word => result.search.includes(word)) ? 1 - numericBonus(result)
    : normalized.length >= 6 && words.every(word => result.identifiers?.includes(word)) ? 2 : 3 }))
    .filter(match => match.score < 3).sort((a, b) => a.score - b.score).slice(0, limit).map(match => match.result);
}
