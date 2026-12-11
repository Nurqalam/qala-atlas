'use client';

import { createContext } from 'react';
import type { MapPoint } from '@/lib/aktau-types';

export interface AktauCameraBookmark {
  center: MapPoint;
  metresPerPixel: number;
  yaw: number;
  focusNonce: number;
}

interface AktauCameraSession {
  restore: () => AktauCameraBookmark | null;
  remember: (camera: AktauCameraBookmark) => void;
}

export const AktauCameraContext = createContext<AktauCameraSession | null>(null);
