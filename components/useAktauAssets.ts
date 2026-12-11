'use client';

import { useEffect, useState } from 'react';
import { FEATURED_HOUSE_ID, validateEvidenceReferences, type AktauCityGuide, type AktauDossier, type AktauPlaces, type AktauView } from '@/lib/aktau-evidence';
import { isSyntheticMapId } from '@/lib/synthetic-map-sync';
import type { AktauDataset } from '@/lib/aktau-types';

export type AktauAsset<T> =
  | { phase: 'loading' | 'error'; retry: () => void; data?: undefined }
  | { phase: 'ready'; retry: () => void; data: T };

const readTimeout = 20_000;

const cityFile = 'city.json';
async function fetchAsset(filename: string, signal: AbortSignal) {
  const response = await fetch('/data/aktau/' + filename, { signal });
  if (!response.ok) throw Error('Aktau asset unavailable');
  return response.json() as Promise<unknown>;
}

// One-use transfer for the public basemap only. Do not put a private workspace,
// synthetic layer, account or permission data into the shared request.
let pendingCity: {controller: AbortController; body: Promise<unknown>; timeout: ReturnType<typeof setTimeout>} | null = null;
export function primeAktauCity() {
  if (pendingCity) return;
  const controller = new AbortController();
  const body = fetchAsset(cityFile,controller.signal);
  // If the request settles before the map mounts, retain the first result or
  // error so the existing retry action can handle it without a duplicate GET.
  void body.catch(() => {});
  const release = () => {
    if (pendingCity?.controller !== controller) return;
    clearTimeout(pendingCity.timeout);
    pendingCity = null;
    controller.abort();
  };
  pendingCity = {controller,body,timeout:setTimeout(release,readTimeout)};
  return release;
}

function useAsset<T extends { schemaVersion: number }>(needed: boolean, filename: string, validate: (body: T) => void): AktauAsset<T> {
  const [value, setValue] = useState<{ phase: 'loading' | 'error'; data?: undefined } | { phase: 'ready'; data: T }>({ phase: 'loading' });
  useEffect(() => {
    if (!needed || value.phase !== 'loading') return;
    const early = filename === cityFile ? pendingCity : null;
    if (early) {
      clearTimeout(early.timeout);
      pendingCity = null;
    }
    const controller = early?.controller ?? new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => { setValue({ phase: 'error' }); controller.abort(); }, readTimeout);
    const read = async () => {
      const body = await (early?.body ?? fetchAsset(filename,signal)) as T;
      if (signal.aborted) return;
      if (!body || body.schemaVersion !== 1) throw Error('Invalid Aktau asset');
      validate(body);
      setValue({ phase: 'ready', data: body });
    };
    void read().catch(() => {
      if (!signal.aborted) setValue({ phase: 'error' });
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [needed, filename, value.phase, validate]);
  return { ...value, retry: () => {
    if (needed && value.phase === 'error') setValue({ phase: 'loading' });
  } };
}

function validateMap(body: AktauDataset) {
  if (!Array.isArray(body.buildings) || !Array.isArray(body.roads) || !Array.isArray(body.areas) ||
      !Array.isArray(body.labels) || !Array.isArray(body.initialBounds) || !body.manifest?.datasetId ||
      !Array.isArray(body.manifest.origin) || !body.manifest.statistics) throw Error('Invalid Aktau map');
}
function validateDossier(body: AktauDossier) {
  if (body.featureId !== FEATURED_HOUSE_ID || !Array.isArray(body.complexFeatureIds) || !Array.isArray(body.places)) {
    throw Error('Invalid Aktau dossier');
  }
  validateEvidenceReferences(body);
}
function validateGuide(body: AktauCityGuide) {
  if (!Array.isArray(body.providers) || !Array.isArray(body.modelOptions)) throw Error('Invalid Aktau guide');
  validateEvidenceReferences(body);
}
function validatePlaces(body: AktauPlaces) {
  if (typeof body.sourceTimestamp !== 'string' || !Array.isArray(body.places) ||
      body.places.some(place => !place || !Array.isArray(place.position) || !Array.isArray(place.sourceIds))) throw Error('Invalid Aktau places');
}

export function useAktauAssets(view: AktauView, selectedId: string | null) {
  const map = view === 'city' || view === 'district';
  const publicPassport = view === 'house' && !isSyntheticMapId(selectedId);
  // Workspace and synthetic-layer data come through their own scoped, revision-checked clients.
  // The map and public materials only request the files used by their active view.
  const city = useAsset<AktauDataset>(map || publicPassport, cityFile, validateMap);
  const dossier = useAsset<AktauDossier>(map || publicPassport && (!selectedId || selectedId === FEATURED_HOUSE_ID), 'green-plaza-8.json', validateDossier);
  const guide = useAsset<AktauCityGuide>(view === 'sources' || publicPassport, 'city-guide.json', validateGuide);
  const places = useAsset<AktauPlaces>(map, 'places.json', validatePlaces);
  return { city, dossier, guide, places };
}
