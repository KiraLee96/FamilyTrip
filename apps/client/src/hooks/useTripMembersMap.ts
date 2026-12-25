/**
 * 兼容老后端的按需成员补全 Hook：
 * 仅当候选行程未返回 `participants` 且日期确实重叠时，才拉一次 `getTripDetail` 并缓存。
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../api/index';
import type { TripParticipantBrief } from '../api/types';

export function useTripMembersMap(needIds: string[]): Record<string, TripParticipantBrief[]> {
  const [map, setMap] = useState<Record<string, TripParticipantBrief[]>>({});
  const fetchedRef = useRef<Set<string>>(new Set());
  const key = useMemo(() => [...new Set(needIds)].sort().join(','), [needIds]);

  useEffect(() => {
    if (!key) return;
    const pending = key.split(',').filter((id) => id !== '' && !fetchedRef.current.has(id));
    if (pending.length === 0) return;

    let cancelled = false;
    for (const id of pending) fetchedRef.current.add(id);

    void Promise.all(
      pending.map(async (id) => {
        try {
          const detail = await api.getTripDetail(id);
          const list: TripParticipantBrief[] = (detail.members ?? []).map((m) => ({
            userId: m.userId,
            displayName: m.displayName,
          }));
          return [id, list] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const patch: Record<string, TripParticipantBrief[]> = {};
      for (const entry of entries) {
        if (entry) patch[entry[0]] = entry[1];
      }
      if (Object.keys(patch).length > 0) {
        setMap((prev) => ({ ...prev, ...patch }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [key]);

  return map;
}
