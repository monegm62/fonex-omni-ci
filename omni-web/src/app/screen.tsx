import { createElement, lazy, Suspense, type ComponentType } from 'react';
import { OmniLoader } from '@/design-system/OmniLoader';

/**
 * A screen in a file of its own, downloaded when it is first opened. Each one is a component of its own,
 * so going from one to another shows the mark at once instead of leaving the old screen in place.
 */
export function screen<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  type Props = M[K] extends ComponentType<infer P> ? P : never;
  const View = lazy(async () => ({ default: (await load())[name] as ComponentType<object> }));

  function Screen(props: Props) {
    return <Suspense fallback={<OmniLoader />}>{createElement(View, props as object)}</Suspense>;
  }
  return Object.assign(Screen, { preload: load });
}
