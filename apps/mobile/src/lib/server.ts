import { useCallback, useEffect, useState } from 'react';
import type { MethodName, Params, Result } from '../protocol';
import { DEMO, demoCall } from './demo';
import { serverFeature, type ServerFeature } from './serverFeature';
import { getClient, newId, useClassify } from './store';

export async function call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
  if (DEMO) return demoCall(method, params) as Result<M>;
  return getClient().request(method, params);
}

export const key = () => newId('k');

export function useServerFeature(method: MethodName): ServerFeature {
  const connected = useClassify((s) => s.connection?.kind === 'connected');
  const features = useClassify((s) => s.features);
  return serverFeature(connected, features, method);
}

export type Loaded<T> = { data: T | null; error: string | null; loading: boolean; reload: () => void; set: (data: T) => void };

export function useServer<M extends MethodName>(method: M, params: Params<M>): Loaded<Result<M>> {
  const connected = useClassify((s) => s.connection?.kind === 'connected');
  const [data, setData] = useState<Result<M> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const paramsKey = JSON.stringify(params);

  useEffect(() => {
    if (!connected) return;
    let live = true;
    call(method, JSON.parse(paramsKey) as Params<M>)
      .then((result) => {
        if (!live) return;
        setData(result);
        setError(null);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [method, paramsKey, connected, tick]);

  const reload = useCallback(() => {
    setLoading(true);
    setTick((n) => n + 1);
  }, []);
  return { data, error, loading: loading && connected, reload, set: setData };
}
