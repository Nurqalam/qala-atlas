const viewBox = '0 0 64 64';

// Vector construction of the approved Q, two rooflines and the turquoise tail.
export const qalaBrandMark = {
  viewBox,
  outline: 'M25 4h13c12 0 21 9 21 21v10c0 6-2 11-6 15l-10-9c3-2 5-6 5-10v-6c0-6-5-11-11-11H25c-6 0-11 5-11 11v6c0 8 5 13 12 13h8l11 10c-2 1-5 1-8 1H25C13 55 4 47 4 35V25C4 13 13 4 25 4Z',
  towers: 'M16 27c0-1 1-2 2-2l7-4c2-1 4 0 4 2v24H16Zm21 6 7-4c1-1 3 0 3 2v12l-4-2H36v-6c0-1 0-2 1-2Z',
  tail: 'M30 41h9c4 0 7 1 10 4l11 11c1 2 0 3-2 3h-7c-2 0-4-1-5-2L30 41Z',
  navy: '#0e3045',
  turquoise: '#199b91',
} as const;

const {outline, towers, tail, navy, turquoise} = qalaBrandMark;
export const qalaFaviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="${navy}" d="${outline} ${towers}"/><path fill="${turquoise}" d="${tail}"/></svg>`;

// Login uses a first-paint favicon without widening the public static-file allowlist.
export const qalaFaviconUrl = 'data:image/svg+xml,' + encodeURIComponent(qalaFaviconSvg);
