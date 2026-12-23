import { useEffect } from 'react';
import { subscribeReachability } from './kube.store';

/** Follows which clusters answer, for as long as the app runs. */
export function ReachabilityEffect(): null {
  useEffect(() => subscribeReachability(), []);
  return null;
}
