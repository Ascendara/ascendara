import { useCallback, useSyncExternalStore } from "react";
import { getConfiguredProviders, getProvider } from "@/services/downloads/debridService";

const DEFAULT_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const EMPTY_HOSTS = Object.freeze({});

const domainsEqual = (a, b) =>
  a === b ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((item, index) => item === b[index]));

const hostsEqual = (current, entries) =>
  current != null &&
  entries.length === Object.keys(current).length &&
  entries.every(([id, domains]) => domainsEqual(current[id], domains));

function createDebridHostsStore({
  getProvider: resolveProvider = getProvider,
  refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
} = {}) {
  const stores = new Map();
  const idleSnapshots = new Map();

  const resolveProviders = providerIds =>
    providerIds ? providerIds.split(",").map(resolveProvider).filter(Boolean) : [];

  const readCachedHosts = (providerIds, providers) => {
    const entries = providers.map(provider => [
      provider.id,
      provider.getCachedSupportedHosts(),
    ]);
    const previous = idleSnapshots.get(providerIds);
    if (hostsEqual(previous, entries)) return previous;
    const next = Object.fromEntries(entries);
    idleSnapshots.set(providerIds, next);
    return next;
  };

  const refreshEntry = entry => {
    if (entry.inFlight) return entry.inFlight;
    const run = Promise.all(
      entry.providers.map(async provider => [
        provider.id,
        await provider.getSupportedHosts(),
      ])
    )
      .then(entries => {
        if (stores.get(entry.key) !== entry || entry.listeners.size === 0) return;
        if (!hostsEqual(entry.hosts, entries)) {
          entry.hosts = Object.fromEntries(entries);
          idleSnapshots.set(entry.key, entry.hosts);
          entry.listeners.forEach(listener => listener());
        }
      })
      .catch(() => {})
      .finally(() => {
        if (entry.inFlight === run) entry.inFlight = null;
      });
    entry.inFlight = run;
    return run;
  };

  const getSnapshot = providerIds => {
    if (!providerIds) return EMPTY_HOSTS;
    const existing = stores.get(providerIds);
    if (existing) return existing.hosts;
    const providers = resolveProviders(providerIds);
    if (providers.length === 0) return EMPTY_HOSTS;
    return readCachedHosts(providerIds, providers);
  };

  const subscribe = (providerIds, listener) => {
    if (!providerIds) return () => {};
    let entry = stores.get(providerIds);
    if (!entry) {
      const providers = resolveProviders(providerIds);
      if (providers.length === 0) return () => {};
      entry = {
        key: providerIds,
        providers,
        hosts: readCachedHosts(providerIds, providers),
        listeners: new Set(),
        timer: null,
        inFlight: null,
      };
      stores.set(providerIds, entry);
    }

    entry.listeners.add(listener);
    if (entry.listeners.size === 1) {
      void refreshEntry(entry);
      entry.timer = setInterval(() => {
        void refreshEntry(entry);
      }, refreshIntervalMs);
    }

    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) {
        if (entry.timer !== null) {
          clearInterval(entry.timer);
          entry.timer = null;
        }
        entry.inFlight = null;
        if (stores.get(providerIds) === entry) {
          stores.delete(providerIds);
        }
      }
    };
  };

  return {
    subscribe,
    getSnapshot,
  };
}

const sharedDebridHostsStore = createDebridHostsStore();

export default function useDebridHosts(settings) {
  const configured = getConfiguredProviders(settings);
  const providerIds =
    configured.length === 0
      ? ""
      : [...new Set(configured.map(provider => provider.id))].sort().join(",");

  const subscribe = useCallback(
    listener => sharedDebridHostsStore.subscribe(providerIds, listener),
    [providerIds]
  );
  const getSnapshot = useCallback(
    () => sharedDebridHostsStore.getSnapshot(providerIds),
    [providerIds]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
