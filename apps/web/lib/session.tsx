'use client';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, setCsrf, type Me } from './api';
import { applyAppearance } from './theme';

/** Platform staff (support or super admin): operator pages and hints (docs/35 G28–G30). Customers never see server setup advice. */
export function useIsStaff() {
  const { data } = useMe();
  return !!data && data.platformRole !== 'none';
}

/** Current user. 401 → null (callers redirect to /login). Also keeps CSRF token and theme in sync. */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async (): Promise<Me | null> => {
      try {
        const { data } = await api<Me>('/me');
        setCsrf(data.csrfToken);
        applyAppearance(data.themePref, data.appearance);
        return data;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          setCsrf(null);
          return null;
        }
        throw e;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}
